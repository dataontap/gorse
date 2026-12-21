import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { AdminBackLink } from "@/components/AdminBackLink";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import {
  Plus,
  Trash2,
  Edit,
  Loader2,
  Save,
  X,
  Radio,
  Globe,
} from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";
import { COUNTRIES } from "@/lib/constants";
import type { CountryCarrier } from "@shared/schema";

export default function AdminCarrierManagement() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [showAdd, setShowAdd] = useState(false);
  const [editing, setEditing] = useState<CountryCarrier | null>(null);

  const { data: carriers = [], isLoading } = useQuery<CountryCarrier[]>({
    queryKey: ["/api/admin/country-carriers"],
  });

  const createMutation = useMutation({
    mutationFn: (data: Partial<CountryCarrier>) => apiRequest("POST", "/api/admin/country-carriers", data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/country-carriers"] });
      setShowAdd(false);
      toast({ title: "Created", description: "Carrier added successfully." });
    },
    onError: (err: any) => {
      toast({ title: "Error", description: err.message || "Failed to add carrier", variant: "destructive" });
    },
  });

  const updateMutation = useMutation({
    mutationFn: ({ id, data }: { id: string; data: Partial<CountryCarrier> }) => apiRequest("PUT", `/api/admin/country-carriers/${id}`, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/country-carriers"] });
      setEditing(null);
      toast({ title: "Updated", description: "Carrier updated successfully." });
    },
    onError: (err: any) => {
      toast({ title: "Error", description: err.message || "Failed to update carrier", variant: "destructive" });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => apiRequest("DELETE", `/api/admin/country-carriers/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/country-carriers"] });
      toast({ title: "Deleted", description: "Carrier removed." });
    },
    onError: (err: any) => {
      toast({ title: "Error", description: err.message || "Failed to delete carrier", variant: "destructive" });
    },
  });

  const toggleActive = (carrier: CountryCarrier) => {
    updateMutation.mutate({ id: carrier.id, data: { isActive: !carrier.isActive } });
  };

  // Group carriers by country for display.
  const byCountry = carriers.reduce<Record<string, CountryCarrier[]>>((acc, carrier) => {
    (acc[carrier.country] ??= []).push(carrier);
    return acc;
  }, {});
  const countryNames = Object.keys(byCountry).sort();

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-50 to-blue-50 p-4 md:p-8">
      <div className="max-w-6xl mx-auto">
        <div className="flex items-center gap-3 mb-6">
          <AdminBackLink variant="ghost" />
        </div>

        <div className="flex items-center gap-3 mb-2">
          <Radio className="h-7 w-7 text-blue-600" />
          <h1 className="text-3xl font-bold text-foreground">Carrier Management</h1>
        </div>
        <p className="text-muted-foreground mb-6 ml-10">
          Manage which carriers are available for each country. The plan wizard's network-preference picker reads from this list.
        </p>

        <Card>
          <CardHeader>
            <div className="flex items-center justify-between">
              <div>
                <CardTitle className="flex items-center gap-2">
                  <Globe className="h-5 w-5 text-blue-500" />
                  Carriers by Country
                </CardTitle>
                <CardDescription className="mt-1">
                  Add, edit, activate or remove carriers per country without code changes.
                </CardDescription>
              </div>
              <div className="flex gap-2">
                <Button size="sm" onClick={() => setShowAdd(true)} data-testid="button-add-carrier">
                  <Plus className="h-4 w-4 mr-1" />
                  Add Carrier
                </Button>
              </div>
            </div>
          </CardHeader>
          <CardContent>
            {isLoading ? (
              <div className="flex items-center justify-center py-8">
                <Loader2 className="h-6 w-6 animate-spin text-blue-500" />
              </div>
            ) : carriers.length === 0 ? (
              <div className="text-center py-8 text-muted-foreground">
                <Radio className="h-12 w-12 mx-auto mb-3 text-muted-foreground" />
                <p className="font-medium">No carriers configured</p>
                <p className="text-sm mt-1">Click "Add Carrier" to create your first country carrier.</p>
              </div>
            ) : (
              <div className="space-y-6">
                {countryNames.map((country) => (
                  <div key={country}>
                    <div className="flex items-center gap-2 mb-2">
                      <Globe className="h-4 w-4 text-blue-500" />
                      <h3 className="font-semibold text-foreground">{country}</h3>
                      <Badge variant="outline" className="text-xs">{byCountry[country].length}</Badge>
                    </div>
                    <div className="space-y-2">
                      {byCountry[country].map((carrier) => (
                        <div
                          key={carrier.id}
                          className={`flex items-center justify-between p-3 rounded-lg border ${
                            carrier.isActive ? "bg-background border-border" : "bg-muted border-border opacity-60"
                          }`}
                          data-testid={`row-carrier-${carrier.id}`}
                        >
                          <div className="flex items-center gap-2">
                            <Radio className="h-4 w-4 text-purple-500" />
                            <span className="font-medium text-foreground">{carrier.name}</span>
                            <Badge variant={carrier.isActive ? "default" : "secondary"} className="text-xs">
                              {carrier.isActive ? "Active" : "Inactive"}
                            </Badge>
                          </div>
                          <div className="flex items-center gap-2 ml-4">
                            <Switch
                              checked={carrier.isActive}
                              onCheckedChange={() => toggleActive(carrier)}
                              data-testid={`switch-active-${carrier.id}`}
                            />
                            <Button variant="ghost" size="icon" onClick={() => setEditing(carrier)} data-testid={`button-edit-${carrier.id}`}>
                              <Edit className="h-4 w-4" />
                            </Button>
                            <Button
                              variant="ghost"
                              size="icon"
                              className="text-red-500 hover:text-red-700"
                              data-testid={`button-delete-${carrier.id}`}
                              onClick={() => {
                                if (confirm(`Delete "${carrier.name}" from ${carrier.country}?`)) {
                                  deleteMutation.mutate(carrier.id);
                                }
                              }}
                            >
                              <Trash2 className="h-4 w-4" />
                            </Button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>

        <CarrierFormDialog
          open={showAdd}
          onOpenChange={setShowAdd}
          title="Add Carrier"
          description="Add a carrier available for a country."
          onSubmit={(data) => createMutation.mutate(data)}
          isPending={createMutation.isPending}
        />

        <CarrierFormDialog
          open={!!editing}
          onOpenChange={() => setEditing(null)}
          title="Edit Carrier"
          description="Update the carrier configuration."
          initialData={editing || undefined}
          onSubmit={(data) => editing && updateMutation.mutate({ id: editing.id, data })}
          isPending={updateMutation.isPending}
        />
      </div>
    </div>
  );
}

function CarrierFormDialog({
  open,
  onOpenChange,
  title,
  description,
  initialData,
  onSubmit,
  isPending,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  initialData?: CountryCarrier;
  onSubmit: (data: Partial<CountryCarrier>) => void;
  isPending: boolean;
}) {
  const { toast } = useToast();
  const [form, setForm] = useState({
    country: COUNTRIES[0]?.value ?? "",
    name: "",
    isActive: true,
    sortOrder: 0,
  });

  const resetForm = () => {
    if (initialData) {
      setForm({
        country: initialData.country,
        name: initialData.name,
        isActive: initialData.isActive,
        sortOrder: initialData.sortOrder ?? 0,
      });
    } else {
      setForm({ country: COUNTRIES[0]?.value ?? "", name: "", isActive: true, sortOrder: 0 });
    }
  };

  return (
    <Dialog open={open} onOpenChange={(val) => { if (!val) onOpenChange(false); else { resetForm(); onOpenChange(true); } }}>
      <DialogContent className="max-w-md" onOpenAutoFocus={() => resetForm()}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div>
            <Label>Country *</Label>
            <Select value={form.country} onValueChange={(val) => setForm({ ...form, country: val })}>
              <SelectTrigger data-testid="select-country">
                <SelectValue placeholder="Select country" />
              </SelectTrigger>
              <SelectContent>
                {COUNTRIES.map((c) => (
                  <SelectItem key={c.value} value={c.value}>{c.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label>Carrier Name *</Label>
            <Input
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              placeholder="e.g., AT&T"
              data-testid="input-carrier-name"
            />
          </div>
          <div>
            <Label>Sort Order</Label>
            <Input
              type="number"
              value={form.sortOrder}
              onChange={(e) => setForm({ ...form, sortOrder: parseInt(e.target.value, 10) || 0 })}
              placeholder="0"
              data-testid="input-sort-order"
            />
            <p className="text-xs text-muted-foreground mt-1">Lower numbers appear first within a country.</p>
          </div>
          <div className="flex items-center space-x-2">
            <Switch
              checked={form.isActive}
              onCheckedChange={(checked) => setForm({ ...form, isActive: checked })}
              id="carrier-active"
              data-testid="switch-form-active"
            />
            <Label htmlFor="carrier-active">Active</Label>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            <X className="h-4 w-4 mr-1" />
            Cancel
          </Button>
          <Button
            data-testid="button-save-carrier"
            onClick={() => {
              if (!form.country.trim() || !form.name.trim()) {
                toast({ title: "Error", description: "Country and Carrier Name are required", variant: "destructive" });
                return;
              }
              onSubmit({
                country: form.country.trim(),
                name: form.name.trim(),
                isActive: form.isActive,
                sortOrder: form.sortOrder,
              });
            }}
            disabled={isPending}
          >
            {isPending ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : <Save className="h-4 w-4 mr-1" />}
            {initialData ? "Save Changes" : "Create Carrier"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
