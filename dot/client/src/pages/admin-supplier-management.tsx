import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "wouter";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { AdminBackLink } from "@/components/AdminBackLink";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import {
  ArrowLeft,
  Plus,
  Trash2,
  Edit,
  Loader2,
  Save,
  X,
  Shuffle,
  Truck,
  Globe,
  Phone,
} from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";
import { useIsPartnerView } from "@/hooks/use-partner-view";

interface ImsiProvider {
  id: string;
  name: string;
  providerCode: string;
  coverageRegions: string[];
  isOxioOwned: boolean;
  isActive: boolean;
  contactInfo: { email?: string; phone?: string; website?: string } | null;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
}

export default function AdminSupplierManagement() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  // Suppliers / IMSI providers are Dot-side network infrastructure. Partners
  // see the roster read-only and cannot add, edit, toggle, or remove them.
  const isPartner = useIsPartnerView();
  const [showAdd, setShowAdd] = useState(false);
  const [editing, setEditing] = useState<ImsiProvider | null>(null);

  const { data: providers = [], isLoading } = useQuery<ImsiProvider[]>({
    queryKey: ["/api/admin/imsi-providers"],
  });

  const createMutation = useMutation({
    mutationFn: (data: Partial<ImsiProvider>) => apiRequest("POST", "/api/admin/imsi-providers", data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/imsi-providers"] });
      setShowAdd(false);
      toast({ title: "Created", description: "Supplier created successfully." });
    },
    onError: (err: any) => {
      toast({ title: "Error", description: err.message || "Failed to create supplier", variant: "destructive" });
    },
  });

  const updateMutation = useMutation({
    mutationFn: ({ id, data }: { id: string; data: Partial<ImsiProvider> }) => apiRequest("PUT", `/api/admin/imsi-providers/${id}`, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/imsi-providers"] });
      setEditing(null);
      toast({ title: "Updated", description: "Supplier updated successfully." });
    },
    onError: (err: any) => {
      toast({ title: "Error", description: err.message || "Failed to update supplier", variant: "destructive" });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => apiRequest("DELETE", `/api/admin/imsi-providers/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/imsi-providers"] });
      toast({ title: "Deleted", description: "Supplier removed." });
    },
    onError: (err: any) => {
      toast({ title: "Error", description: err.message || "Failed to delete supplier", variant: "destructive" });
    },
  });

  const seedMutation = useMutation({
    mutationFn: () => apiRequest("POST", "/api/admin/imsi-providers/seed"),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/imsi-providers"] });
      toast({ title: "Seeded", description: "Default suppliers have been created." });
    },
    onError: (err: any) => {
      toast({ title: "Error", description: err.message || "Failed to seed suppliers", variant: "destructive" });
    },
  });

  const toggleActive = (provider: ImsiProvider) => {
    updateMutation.mutate({ id: provider.id, data: { isActive: !provider.isActive } });
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-50 to-blue-50 p-4 md:p-8">
      <div className="max-w-6xl mx-auto">
        <div className="flex items-center gap-3 mb-6">
          <AdminBackLink variant="ghost" />
        </div>

        <div className="flex items-center gap-3 mb-2">
          <Truck className="h-7 w-7 text-blue-600" />
          <h1 className="text-3xl font-bold text-foreground">Supplier Management</h1>
        </div>
        <p className="text-muted-foreground mb-6 ml-10">
          Manage IMSI providers and supplier partnerships for network coverage.
        </p>

        <Card>
          <CardHeader>
            <div className="flex items-center justify-between">
              <div>
                <CardTitle className="flex items-center gap-2">
                  <Globe className="h-5 w-5 text-blue-500" />
                  IMSI Providers
                </CardTitle>
                <CardDescription className="mt-1">
                  Configure IMSI providers including Dot-owned and partner networks.
                </CardDescription>
              </div>
              {!isPartner && (
                <div className="flex gap-2">
                  {providers.length === 0 && (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => seedMutation.mutate()}
                      disabled={seedMutation.isPending}
                    >
                      {seedMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : <Shuffle className="h-4 w-4 mr-1" />}
                      Seed Defaults
                    </Button>
                  )}
                  <Button size="sm" onClick={() => setShowAdd(true)}>
                    <Plus className="h-4 w-4 mr-1" />
                    Add Supplier
                  </Button>
                </div>
              )}
            </div>
          </CardHeader>
          <CardContent>
            {isLoading ? (
              <div className="flex items-center justify-center py-8">
                <Loader2 className="h-6 w-6 animate-spin text-blue-500" />
              </div>
            ) : providers.length === 0 ? (
              <div className="text-center py-8 text-muted-foreground">
                <Truck className="h-12 w-12 mx-auto mb-3 text-muted-foreground" />
                <p className="font-medium">No suppliers configured</p>
                <p className="text-sm mt-1">
                  {isPartner
                    ? "No supplier networks have been configured yet."
                    : 'Click "Seed Defaults" to load standard suppliers or "Add Supplier" to create custom ones.'}
                </p>
              </div>
            ) : (
              <div className="space-y-3">
                {providers.map((provider) => (
                  <div
                    key={provider.id}
                    className={`flex items-center justify-between p-4 rounded-lg border ${
                      provider.isActive ? "bg-background border-border" : "bg-muted border-border opacity-60"
                    }`}
                  >
                    <div className="flex-1">
                      <div className="flex items-center gap-2">
                        <span className="font-medium text-foreground">{provider.name}</span>
                        <Badge variant="outline" className="text-xs font-mono">
                          {provider.providerCode}
                        </Badge>
                        <Badge variant={provider.isActive ? "default" : "secondary"} className="text-xs">
                          {provider.isActive ? "Active" : "Inactive"}
                        </Badge>
                        {provider.isOxioOwned && (
                          <Badge variant="default" className="text-xs bg-blue-600">
                            Dot-Owned
                          </Badge>
                        )}
                      </div>
                      <div className="flex flex-wrap gap-2 mt-2">
                        {Array.isArray(provider.coverageRegions) && provider.coverageRegions.map((region: string, i: number) => (
                          <Badge key={i} variant="outline" className="text-xs">
                            <Globe className="h-3 w-3 mr-1" />
                            {region}
                          </Badge>
                        ))}
                      </div>
                      {provider.contactInfo && (
                        <div className="flex items-center gap-1 mt-1 text-xs text-muted-foreground">
                          <Phone className="h-3 w-3" />
                          {typeof provider.contactInfo === 'object' ? (provider.contactInfo.email || provider.contactInfo.phone || JSON.stringify(provider.contactInfo)) : String(provider.contactInfo)}
                        </div>
                      )}
                      {provider.notes && (
                        <p className="text-sm text-muted-foreground mt-1">{provider.notes}</p>
                      )}
                    </div>
                    {!isPartner && (
                      <div className="flex items-center gap-2 ml-4">
                        <Switch
                          checked={provider.isActive}
                          onCheckedChange={() => toggleActive(provider)}
                        />
                        <Button variant="ghost" size="icon" onClick={() => setEditing(provider)}>
                          <Edit className="h-4 w-4" />
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="text-red-500 hover:text-red-700"
                          onClick={() => {
                            if (confirm(`Delete "${provider.name}"?`)) {
                              deleteMutation.mutate(provider.id);
                            }
                          }}
                        >
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>

        <SupplierFormDialog
          open={showAdd}
          onOpenChange={setShowAdd}
          title="Add Supplier"
          description="Create a new IMSI provider / supplier."
          onSubmit={(data) => createMutation.mutate(data)}
          isPending={createMutation.isPending}
        />

        <SupplierFormDialog
          open={!!editing}
          onOpenChange={() => setEditing(null)}
          title="Edit Supplier"
          description="Update the supplier configuration."
          initialData={editing || undefined}
          onSubmit={(data) => editing && updateMutation.mutate({ id: editing.id, data })}
          isPending={updateMutation.isPending}
        />
      </div>
    </div>
  );
}

function SupplierFormDialog({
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
  initialData?: ImsiProvider;
  onSubmit: (data: Partial<ImsiProvider>) => void;
  isPending: boolean;
}) {
  const { toast } = useToast();
  const [form, setForm] = useState({
    name: "",
    providerCode: "",
    coverageRegions: "",
    isOxioOwned: false,
    contactEmail: "",
    contactPhone: "",
    notes: "",
  });

  const resetForm = () => {
    if (initialData) {
      setForm({
        name: initialData.name,
        providerCode: initialData.providerCode,
        coverageRegions: Array.isArray(initialData.coverageRegions) ? initialData.coverageRegions.join(", ") : "",
        isOxioOwned: initialData.isOxioOwned || false,
        contactEmail: initialData.contactInfo?.email || "",
        contactPhone: initialData.contactInfo?.phone || "",
        notes: initialData.notes || "",
      });
    } else {
      setForm({ name: "", providerCode: "", coverageRegions: "", isOxioOwned: false, contactEmail: "", contactPhone: "", notes: "" });
    }
  };

  return (
    <Dialog open={open} onOpenChange={(val) => { if (!val) onOpenChange(false); else { resetForm(); onOpenChange(true); } }}>
      <DialogContent className="max-w-lg" onOpenAutoFocus={() => resetForm()}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div>
            <Label>Provider Name *</Label>
            <Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="e.g., Dot USA" />
          </div>
          <div>
            <Label>Provider Code *</Label>
            <Input value={form.providerCode} onChange={(e) => setForm({ ...form, providerCode: e.target.value })} placeholder="e.g., OXIO_USA" />
          </div>
          <div>
            <Label>Coverage Regions (comma-separated)</Label>
            <Input value={form.coverageRegions} onChange={(e) => setForm({ ...form, coverageRegions: e.target.value })} placeholder="e.g., USA, Mexico" />
          </div>
          <div className="flex items-center space-x-2">
            <Checkbox checked={form.isOxioOwned} onCheckedChange={(checked) => setForm({ ...form, isOxioOwned: !!checked })} id="oxio-owned" />
            <Label htmlFor="oxio-owned">Dot-Owned Provider</Label>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label>Contact Email</Label>
              <Input value={form.contactEmail} onChange={(e) => setForm({ ...form, contactEmail: e.target.value })} placeholder="partner@example.com" />
            </div>
            <div>
              <Label>Contact Phone</Label>
              <Input value={form.contactPhone} onChange={(e) => setForm({ ...form, contactPhone: e.target.value })} placeholder="+1-555-0100" />
            </div>
          </div>
          <div>
            <Label>Notes</Label>
            <Textarea value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} placeholder="Additional notes..." rows={3} />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            <X className="h-4 w-4 mr-1" />
            Cancel
          </Button>
          <Button
            onClick={() => {
              if (!form.name.trim() || !form.providerCode.trim()) {
                toast({ title: "Error", description: "Name and Provider Code are required", variant: "destructive" });
                return;
              }
              const regions = form.coverageRegions.split(",").map(r => r.trim()).filter(Boolean);
              const contactInfo = (form.contactEmail || form.contactPhone)
                ? { email: form.contactEmail.trim() || undefined, phone: form.contactPhone.trim() || undefined }
                : null;
              onSubmit({
                name: form.name.trim(),
                providerCode: form.providerCode.trim(),
                coverageRegions: regions,
                isOxioOwned: form.isOxioOwned,
                contactInfo,
                notes: form.notes.trim() || null,
              });
            }}
            disabled={isPending}
          >
            {isPending ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : <Save className="h-4 w-4 mr-1" />}
            {initialData ? "Save Changes" : "Create Supplier"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
