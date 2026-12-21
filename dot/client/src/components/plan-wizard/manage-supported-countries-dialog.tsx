import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Separator } from "@/components/ui/separator";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from "@/components/ui/alert-dialog";
import { Checkbox } from "@/components/ui/checkbox";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { apiRequest } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { 
  Search, 
  Plus, 
  Trash2, 
  Download, 
  Upload, 
  Eye, 
  EyeOff, 
  Globe, 
  Calendar,
  User,
  AlertTriangle,
  CheckCircle,
  XCircle
} from "lucide-react";

interface ManageSupportedCountriesDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

interface SupportedCountry {
  id: string;
  countryName: string;
  countryCode: string;
  isActive: boolean;
  addedAt: string;
  updatedAt: string;
}

interface AuditLog {
  id: string;
  action: string;
  countryName: string;
  countryId?: string;
  adminUser: string;
  changes?: any;
  notes?: string;
  timestamp: string;
}

export default function ManageSupportedCountriesDialog({ 
  open, 
  onOpenChange 
}: ManageSupportedCountriesDialogProps) {
  const [searchTerm, setSearchTerm] = useState("");
  const [selectedCountries, setSelectedCountries] = useState<Set<string>>(new Set());
  const [newCountryName, setNewCountryName] = useState("");
  const [newCountryCode, setNewCountryCode] = useState("");
  const [showInactive, setShowInactive] = useState(false);
  const [activeTab, setActiveTab] = useState("countries");
  
  const { toast } = useToast();
  const queryClient = useQueryClient();

  // Fetch supported countries
  const { data: countries = [], isLoading: countriesLoading } = useQuery<SupportedCountry[]>({
    queryKey: ["/api/admin/supported-roaming-countries"],
    enabled: open,
  });

  // Fetch audit logs
  const { data: auditLogs = [], isLoading: logsLoading } = useQuery<AuditLog[]>({
    queryKey: ["/api/admin/roaming-countries-logs"],
    enabled: open && activeTab === "logs",
  });

  // Add country mutation
  const addCountryMutation = useMutation({
    mutationFn: async (countryData: { countryName: string; countryCode: string; adminUser: string }) => {
      const response = await apiRequest("POST", "/api/admin/supported-roaming-countries", countryData);
      return response.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/supported-roaming-countries"] });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/roaming-countries-logs"] });
      toast({
        title: "Country Added",
        description: "The country has been added to the supported list.",
      });
      setNewCountryName("");
      setNewCountryCode("");
    },
    onError: () => {
      toast({
        title: "Error",
        description: "Failed to add country.",
        variant: "destructive",
      });
    },
  });

  // Bulk import mutation
  const bulkImportMutation = useMutation({
    mutationFn: async (data: { countries: Array<{ countryName: string; countryCode: string }>; adminUser: string }) => {
      const response = await apiRequest("POST", "/api/admin/supported-roaming-countries/bulk", data);
      return response.json();
    },
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/supported-roaming-countries"] });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/roaming-countries-logs"] });
      toast({
        title: "Bulk Import Complete",
        description: `Successfully imported ${data.countries?.length || 0} countries.`,
      });
    },
    onError: () => {
      toast({
        title: "Import Failed",
        description: "Failed to import countries.",
        variant: "destructive",
      });
    },
  });

  // Delete countries mutation
  const deleteCountryMutation = useMutation({
    mutationFn: async (countryId: string) => {
      await apiRequest("DELETE", `/api/admin/supported-roaming-countries/${countryId}`, { adminUser: "admin" });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/supported-roaming-countries"] });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/roaming-countries-logs"] });
      toast({
        title: "Country Removed",
        description: "The country has been removed from the supported list.",
      });
    },
    onError: () => {
      toast({
        title: "Error", 
        description: "Failed to remove country.",
        variant: "destructive",
      });
    },
  });

  // Toggle country status mutation
  const toggleCountryMutation = useMutation({
    mutationFn: async ({ countryId, isActive }: { countryId: string; isActive: boolean }) => {
      if (isActive) {
        // Reactivate
        const response = await apiRequest("PATCH", `/api/admin/supported-roaming-countries/${countryId}`, {
          isActive: true,
          adminUser: "admin"
        });
        return response.json();
      } else {
        // Deactivate
        const response = await apiRequest("PATCH", `/api/admin/supported-roaming-countries/${countryId}/deactivate`, {
          adminUser: "admin"
        });
        return response.json();
      }
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/supported-roaming-countries"] });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/roaming-countries-logs"] });
      toast({
        title: "Status Updated",
        description: "Country status has been updated.",
      });
    },
    onError: () => {
      toast({
        title: "Error",
        description: "Failed to update country status.",
        variant: "destructive",
      });
    },
  });

  // Filter countries based on search and active status
  const filteredCountries = countries.filter(country => {
    const matchesSearch = country.countryName.toLowerCase().includes(searchTerm.toLowerCase()) ||
                         country.countryCode.toLowerCase().includes(searchTerm.toLowerCase());
    const matchesStatus = showInactive ? true : country.isActive;
    return matchesSearch && matchesStatus;
  });

  const handleAddCountry = () => {
    if (!newCountryName.trim() || !newCountryCode.trim()) {
      toast({
        title: "Required Fields",
        description: "Please enter both country name and code.",
        variant: "destructive",
      });
      return;
    }

    addCountryMutation.mutate({
      countryName: newCountryName.trim(),
      countryCode: newCountryCode.trim().toUpperCase(),
      adminUser: "admin"
    });
  };

  const handleBulkDelete = () => {
    if (selectedCountries.size === 0) {
      toast({
        title: "No Selection",
        description: "Please select countries to delete.",
        variant: "destructive",
      });
      return;
    }

    // Delete each selected country
    Array.from(selectedCountries).forEach(countryId => {
      deleteCountryMutation.mutate(countryId);
    });
    setSelectedCountries(new Set());
  };

  const handleSelectAll = () => {
    if (selectedCountries.size === filteredCountries.length) {
      setSelectedCountries(new Set());
    } else {
      setSelectedCountries(new Set(filteredCountries.map(c => c.id)));
    }
  };

  const handleExport = () => {
    const csvContent = [
      "Country Name,Country Code,Status,Added Date",
      ...countries.map(c => `${c.countryName},${c.countryCode},${c.isActive ? "Active" : "Inactive"},${new Date(c.addedAt).toLocaleDateString()}`)
    ].join("\n");

    const blob = new Blob([csvContent], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `supported-roaming-countries-${new Date().toISOString().split('T')[0]}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);

    toast({
      title: "Export Complete",
      description: "Countries list has been exported to CSV.",
    });
  };

  const formatLogAction = (action: string) => {
    const actionMap: Record<string, { label: string; color: string }> = {
      ADD: { label: "Added", color: "bg-green-100 text-green-800 dark:bg-transparent dark:text-green-300 dark:border-green-700" },
      REMOVE: { label: "Removed", color: "bg-red-100 text-red-800 dark:bg-transparent dark:text-red-300 dark:border-red-700" },
      UPDATE: { label: "Updated", color: "bg-blue-100 text-blue-800 dark:bg-transparent dark:text-blue-300 dark:border-blue-700" },
      DEACTIVATE: { label: "Deactivated", color: "bg-orange-100 text-orange-800 dark:bg-transparent dark:text-orange-300 dark:border-orange-700" },
      BULK_IMPORT: { label: "Bulk Import", color: "bg-purple-100 text-purple-800 dark:bg-transparent dark:text-purple-300 dark:border-purple-700" },
    };
    return actionMap[action] || { label: action, color: "bg-muted text-foreground" };
  };

  const handleClose = () => {
    setSearchTerm("");
    setSelectedCountries(new Set());
    setNewCountryName("");
    setNewCountryCode("");
    setShowInactive(false);
    setActiveTab("countries");
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={handleClose}>
      <DialogContent className="max-w-4xl max-h-[90vh] flex flex-col" data-testid="dialog-manage-countries">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Globe className="h-5 w-5" />
            Manage Supported Roaming Countries
          </DialogTitle>
          <DialogDescription>
            Administer the list of countries that support roaming services. Changes will be reflected in plan configurations.
          </DialogDescription>
        </DialogHeader>

        <Tabs value={activeTab} onValueChange={setActiveTab} className="flex-1 flex flex-col">
          <TabsList className="grid w-full grid-cols-2">
            <TabsTrigger value="countries">Countries ({countries.length})</TabsTrigger>
            <TabsTrigger value="logs">Audit Log</TabsTrigger>
          </TabsList>

          <TabsContent value="countries" className="flex-1 flex flex-col space-y-4">
            {/* Search and Controls */}
            <div className="flex flex-col gap-4">
              <div className="flex gap-2">
                <div className="relative flex-1">
                  <Search className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
                  <Input
                    placeholder="Search countries..."
                    value={searchTerm}
                    onChange={(e) => setSearchTerm(e.target.value)}
                    className="pl-9"
                    data-testid="input-search-countries"
                  />
                </div>
                <Button
                  variant="outline"
                  onClick={() => setShowInactive(!showInactive)}
                  data-testid="button-toggle-inactive"
                >
                  {showInactive ? <Eye className="h-4 w-4 mr-2" /> : <EyeOff className="h-4 w-4 mr-2" />}
                  {showInactive ? "Hide Inactive" : "Show Inactive"}
                </Button>
                <Button
                  variant="outline"
                  onClick={handleExport}
                  data-testid="button-export"
                >
                  <Download className="h-4 w-4 mr-2" />
                  Export
                </Button>
              </div>

              {/* Add New Country */}
              <Card>
                <CardHeader className="pb-4">
                  <CardTitle className="text-sm flex items-center gap-2">
                    <Plus className="h-4 w-4" />
                    Add New Country
                  </CardTitle>
                </CardHeader>
                <CardContent className="space-y-4">
                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <Label htmlFor="country-name">Country Name</Label>
                      <Input
                        id="country-name"
                        placeholder="e.g., United Kingdom"
                        value={newCountryName}
                        onChange={(e) => setNewCountryName(e.target.value)}
                        data-testid="input-new-country-name"
                      />
                    </div>
                    <div>
                      <Label htmlFor="country-code">Country Code</Label>
                      <Input
                        id="country-code"
                        placeholder="e.g., GB"
                        value={newCountryCode}
                        onChange={(e) => setNewCountryCode(e.target.value.toUpperCase())}
                        maxLength={3}
                        data-testid="input-new-country-code"
                      />
                    </div>
                  </div>
                  <Button
                    onClick={handleAddCountry}
                    disabled={addCountryMutation.isPending}
                    data-testid="button-add-country"
                  >
                    {addCountryMutation.isPending ? "Adding..." : "Add Country"}
                  </Button>
                </CardContent>
              </Card>

              {/* Bulk Actions */}
              {selectedCountries.size > 0 && (
                <Card className="border-orange-200 bg-orange-50 dark:bg-transparent dark:border-orange-800">
                  <CardContent className="pt-4">
                    <div className="flex items-center justify-between">
                      <span className="text-sm font-medium">
                        {selectedCountries.size} countries selected
                      </span>
                      <div className="flex gap-2">
                        <AlertDialog>
                          <AlertDialogTrigger asChild>
                            <Button variant="destructive" size="sm" data-testid="button-bulk-delete">
                              <Trash2 className="h-4 w-4 mr-2" />
                              Delete Selected
                            </Button>
                          </AlertDialogTrigger>
                          <AlertDialogContent>
                            <AlertDialogHeader>
                              <AlertDialogTitle>Confirm Deletion</AlertDialogTitle>
                              <AlertDialogDescription>
                                Are you sure you want to delete {selectedCountries.size} selected countries? 
                                This action cannot be undone.
                              </AlertDialogDescription>
                            </AlertDialogHeader>
                            <AlertDialogFooter>
                              <AlertDialogCancel>Cancel</AlertDialogCancel>
                              <AlertDialogAction onClick={handleBulkDelete}>
                                Delete Countries
                              </AlertDialogAction>
                            </AlertDialogFooter>
                          </AlertDialogContent>
                        </AlertDialog>
                      </div>
                    </div>
                  </CardContent>
                </Card>
              )}
            </div>

            {/* Countries List */}
            <ScrollArea className="flex-1 max-h-[400px]">
              {countriesLoading ? (
                <div className="flex items-center justify-center p-8">
                  <div className="text-muted-foreground">Loading countries...</div>
                </div>
              ) : filteredCountries.length === 0 ? (
                <div className="flex items-center justify-center p-8">
                  <div className="text-center">
                    <Globe className="h-12 w-12 text-muted-foreground mx-auto mb-4" />
                    <div className="text-muted-foreground">
                      {searchTerm ? "No countries match your search" : "No countries found"}
                    </div>
                  </div>
                </div>
              ) : (
                <div className="space-y-2">
                  <div className="flex items-center gap-2 p-2 bg-muted/50 rounded">
                    <Checkbox
                      checked={selectedCountries.size === filteredCountries.length}
                      onCheckedChange={handleSelectAll}
                      data-testid="checkbox-select-all"
                    />
                    <span className="text-sm font-medium">Select All ({filteredCountries.length})</span>
                  </div>
                  
                  {filteredCountries.map((country) => (
                    <Card key={country.id} className={`${!country.isActive ? 'opacity-60' : ''}`}>
                      <CardContent className="p-4">
                        <div className="flex items-center justify-between">
                          <div className="flex items-center gap-3">
                            <Checkbox
                              checked={selectedCountries.has(country.id)}
                              onCheckedChange={(checked) => {
                                const newSelected = new Set(selectedCountries);
                                if (checked) {
                                  newSelected.add(country.id);
                                } else {
                                  newSelected.delete(country.id);
                                }
                                setSelectedCountries(newSelected);
                              }}
                              data-testid={`checkbox-country-${country.id}`}
                            />
                            <div>
                              <div className="flex items-center gap-2">
                                <span className="font-medium">{country.countryName}</span>
                                <Badge variant="outline">{country.countryCode}</Badge>
                                {country.isActive ? (
                                  <Badge className="bg-green-100 text-green-800 dark:bg-transparent dark:text-green-300 dark:border-green-700">
                                    <CheckCircle className="h-3 w-3 mr-1" />
                                    Active
                                  </Badge>
                                ) : (
                                  <Badge variant="secondary" className="bg-red-100 text-red-800 dark:bg-transparent dark:text-red-300 dark:border-red-700">
                                    <XCircle className="h-3 w-3 mr-1" />
                                    Inactive
                                  </Badge>
                                )}
                              </div>
                              <div className="text-xs text-muted-foreground">
                                Added: {new Date(country.addedAt).toLocaleDateString()}
                                {country.updatedAt !== country.addedAt && (
                                  <> • Updated: {new Date(country.updatedAt).toLocaleDateString()}</>
                                )}
                              </div>
                            </div>
                          </div>
                          <div className="flex items-center gap-2">
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() => toggleCountryMutation.mutate({
                                countryId: country.id,
                                isActive: !country.isActive
                              })}
                              disabled={toggleCountryMutation.isPending}
                              data-testid={`button-toggle-${country.id}`}
                            >
                              {country.isActive ? "Deactivate" : "Activate"}
                            </Button>
                            <AlertDialog>
                              <AlertDialogTrigger asChild>
                                <Button
                                  variant="outline"
                                  size="sm"
                                  className="text-red-600 hover:text-red-700 dark:text-red-400 dark:hover:text-red-300"
                                  data-testid={`button-delete-${country.id}`}
                                >
                                  <Trash2 className="h-4 w-4" />
                                </Button>
                              </AlertDialogTrigger>
                              <AlertDialogContent>
                                <AlertDialogHeader>
                                  <AlertDialogTitle>Confirm Deletion</AlertDialogTitle>
                                  <AlertDialogDescription>
                                    Are you sure you want to delete "{country.countryName}"? 
                                    This action cannot be undone.
                                  </AlertDialogDescription>
                                </AlertDialogHeader>
                                <AlertDialogFooter>
                                  <AlertDialogCancel>Cancel</AlertDialogCancel>
                                  <AlertDialogAction
                                    onClick={() => deleteCountryMutation.mutate(country.id)}
                                  >
                                    Delete Country
                                  </AlertDialogAction>
                                </AlertDialogFooter>
                              </AlertDialogContent>
                            </AlertDialog>
                          </div>
                        </div>
                      </CardContent>
                    </Card>
                  ))}
                </div>
              )}
            </ScrollArea>
          </TabsContent>

          <TabsContent value="logs" className="flex-1 flex flex-col">
            <ScrollArea className="flex-1 max-h-[500px]">
              {logsLoading ? (
                <div className="flex items-center justify-center p-8">
                  <div className="text-muted-foreground">Loading audit logs...</div>
                </div>
              ) : auditLogs.length === 0 ? (
                <div className="flex items-center justify-center p-8">
                  <div className="text-center">
                    <Calendar className="h-12 w-12 text-muted-foreground mx-auto mb-4" />
                    <div className="text-muted-foreground">No audit logs found</div>
                  </div>
                </div>
              ) : (
                <div className="space-y-3">
                  {auditLogs.map((log) => {
                    const actionStyle = formatLogAction(log.action);
                    return (
                      <Card key={log.id}>
                        <CardContent className="p-4">
                          <div className="flex items-start justify-between">
                            <div className="space-y-2">
                              <div className="flex items-center gap-2">
                                <Badge className={actionStyle.color}>
                                  {actionStyle.label}
                                </Badge>
                                <span className="font-medium">{log.countryName}</span>
                              </div>
                              {log.notes && (
                                <p className="text-sm text-muted-foreground">{log.notes}</p>
                              )}
                              <div className="flex items-center gap-4 text-xs text-muted-foreground">
                                <span className="flex items-center gap-1">
                                  <User className="h-3 w-3" />
                                  {log.adminUser}
                                </span>
                                <span className="flex items-center gap-1">
                                  <Calendar className="h-3 w-3" />
                                  {new Date(log.timestamp).toLocaleString()}
                                </span>
                              </div>
                            </div>
                          </div>
                        </CardContent>
                      </Card>
                    );
                  })}
                </div>
              )}
            </ScrollArea>
          </TabsContent>
        </Tabs>

        <DialogFooter>
          <Button variant="outline" onClick={handleClose} data-testid="button-close">
            Close
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}