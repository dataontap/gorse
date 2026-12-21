import { useEffect, useMemo, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useLocation } from "wouter";
import {
  Loader2,
  Plus,
  Pencil,
  Trash2,
  Save,
  X,
  ShieldAlert,
  Settings2,
  Globe2,
  CheckCircle2,
  XCircle,
  Lock,
} from "lucide-react";

import { apiRequest, queryClient } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import type { InsertServiceProfile, ServiceProfile, User } from "@shared/schema";

type ProfilePayload = Omit<InsertServiceProfile, "isSystem">;
type MutationError = Error | { message?: string };
function errorMessage(e: MutationError): string {
  return (e as { message?: string }).message ?? "Request failed";
}

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { Separator } from "@/components/ui/separator";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";

const COUNTRY_OPTIONS = ["USA", "Mexico", "Global"];
const CATEGORY_OPTIONS: { value: ServiceProfile["category"]; label: string }[] = [
  { value: "consumer", label: "Consumer" },
  { value: "data_only", label: "Data-Only" },
  { value: "m2m_iot", label: "M2M / IoT" },
  { value: "b2b_voice", label: "B2B Voice" },
];
const SIM_TYPE_OPTIONS = ["SIM", "eSIM", "Both"] as const;

interface FormState {
  code: string;
  name: string;
  description: string;
  country: string;
  category: ServiceProfile["category"];
  enabledServices: string;
  optionalServices: string;
  connectivity: string;
  simType: (typeof SIM_TYPE_OPTIONS)[number];
  isActive: boolean;
}

const EMPTY_FORM: FormState = {
  code: "",
  name: "",
  description: "",
  country: "USA",
  category: "consumer",
  enabledServices: "",
  optionalServices: "",
  connectivity: "LTE, 5G",
  simType: "eSIM",
  isActive: true,
};

function toCsv(arr: unknown): string {
  if (!Array.isArray(arr)) return "";
  return arr.filter((x) => typeof x === "string").join(", ");
}
function fromCsv(s: string): string[] {
  return s.split(",").map((x) => x.trim()).filter(Boolean);
}

export default function AdminServiceProfiles() {
  const [, setLocation] = useLocation();
  const { toast } = useToast();

  const { data: user, isLoading: userLoading } = useQuery<User>({
    queryKey: ["/api/auth/user"],
    retry: false,
  });

  const isOwner = user?.role === "owner";

  useEffect(() => {
    if (!userLoading && !user) setLocation("/login");
    else if (!userLoading && user && !isOwner) setLocation("/");
  }, [userLoading, user, isOwner, setLocation]);

  const { data: profiles = [], isLoading: profilesLoading } = useQuery<ServiceProfile[]>({
    queryKey: ["/api/admin/service-profiles", { includeInactive: true }],
    queryFn: async () => {
      const res = await fetch("/api/admin/service-profiles?includeInactive=true", { credentials: "include" });
      if (!res.ok) throw new Error("Failed to load service profiles");
      return res.json();
    },
    enabled: !!user && isOwner,
  });

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<ServiceProfile | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<ServiceProfile | null>(null);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);

  const openCreate = () => {
    setEditing(null);
    setForm(EMPTY_FORM);
    setDialogOpen(true);
  };
  const openEdit = (p: ServiceProfile) => {
    setEditing(p);
    setForm({
      code: p.code,
      name: p.name,
      description: p.description ?? "",
      country: p.country,
      category: (p.category as ServiceProfile["category"]) ?? "consumer",
      enabledServices: toCsv(p.enabledServices),
      optionalServices: toCsv(p.optionalServices),
      connectivity: toCsv(p.connectivity),
      simType: (p.simType as (typeof SIM_TYPE_OPTIONS)[number]) ?? "eSIM",
      isActive: !!p.isActive,
    });
    setDialogOpen(true);
  };

  const buildPayload = () => ({
    code: form.code.trim(),
    name: form.name.trim(),
    description: form.description.trim() || null,
    country: form.country,
    category: form.category,
    enabledServices: fromCsv(form.enabledServices),
    optionalServices: fromCsv(form.optionalServices),
    connectivity: fromCsv(form.connectivity),
    simType: form.simType,
    isActive: form.isActive,
  });

  const createMut = useMutation({
    mutationFn: (data: ProfilePayload) => apiRequest("POST", "/api/admin/service-profiles", data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/service-profiles"] });
      queryClient.invalidateQueries({ queryKey: ["/api/service-profiles"] });
      toast({ title: "Service profile created" });
      setDialogOpen(false);
    },
    onError: (e: MutationError) => toast({ title: "Failed", description: errorMessage(e), variant: "destructive" }),
  });
  const updateMut = useMutation({
    mutationFn: ({ id, data }: { id: string; data: Partial<ProfilePayload> }) =>
      apiRequest("PUT", `/api/admin/service-profiles/${id}`, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/service-profiles"] });
      queryClient.invalidateQueries({ queryKey: ["/api/service-profiles"] });
      toast({ title: "Service profile updated" });
      setDialogOpen(false);
    },
    onError: (e: MutationError) => toast({ title: "Failed", description: errorMessage(e), variant: "destructive" }),
  });
  const deleteMut = useMutation({
    mutationFn: (id: string) => apiRequest("DELETE", `/api/admin/service-profiles/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/service-profiles"] });
      queryClient.invalidateQueries({ queryKey: ["/api/service-profiles"] });
      toast({ title: "Service profile deleted" });
      setConfirmDelete(null);
    },
    onError: (e: MutationError) => toast({ title: "Failed", description: errorMessage(e), variant: "destructive" }),
  });

  const grouped = useMemo(() => {
    const out: Record<string, ServiceProfile[]> = {};
    for (const p of profiles) {
      const k = p.country || "Other";
      out[k] = out[k] || [];
      out[k].push(p);
    }
    return out;
  }, [profiles]);

  if (userLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
      </div>
    );
  }
  if (!isOwner) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center gap-3 p-6">
        <ShieldAlert className="h-14 w-14 text-destructive" />
        <h2 className="text-xl font-semibold">Owner access required</h2>
        <p className="text-muted-foreground text-sm">Service Profiles can only be managed by an Owner.</p>
      </div>
    );
  }

  return (
    <div className="container mx-auto py-8 space-y-6" data-testid="page-service-profiles">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h1 className="text-3xl font-bold flex items-center gap-2">
            <Settings2 className="h-7 w-7 text-primary" />
            Service Profiles
          </h1>
          <p className="text-muted-foreground mt-1 max-w-2xl">
            The Dot-facing provisioning template attached to every Plan. When a subscriber's
            plan changes but the Service Profile stays the same, Dot reprovisioning is skipped.
          </p>
        </div>
        <div className="flex items-center gap-2">
          {!isOwner && (
            <Badge variant="outline" className="gap-1">
              <Lock className="h-3 w-3" /> Read-only (Owner edits)
            </Badge>
          )}
          {isOwner && (
            <Button onClick={openCreate} data-testid="button-new-profile">
              <Plus className="h-4 w-4 mr-1" />
              New Profile
            </Button>
          )}
        </div>
      </div>

      {profilesLoading ? (
        <div className="flex items-center justify-center py-16">
          <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
        </div>
      ) : profiles.length === 0 ? (
        <Card>
          <CardContent className="py-12 text-center text-muted-foreground">
            No service profiles yet. {isOwner && "Click \"New Profile\" to create one."}
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-6">
          {Object.entries(grouped).map(([country, list]) => (
            <Card key={country} data-testid={`group-${country}`}>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-lg">
                  <Globe2 className="h-5 w-5 text-muted-foreground" />
                  {country}
                  <Badge variant="secondary">{list.length}</Badge>
                </CardTitle>
                <CardDescription>Service profiles available in {country}.</CardDescription>
              </CardHeader>
              <CardContent>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Name</TableHead>
                      <TableHead>Category</TableHead>
                      <TableHead>SIM</TableHead>
                      <TableHead>Connectivity</TableHead>
                      <TableHead>Enabled Services</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead className="text-right">Actions</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {list.map((p) => (
                      <TableRow key={p.id} data-testid={`row-profile-${p.code}`}>
                        <TableCell>
                          <div className="font-medium">{p.name}</div>
                          <div className="text-xs text-muted-foreground font-mono">{p.code}</div>
                        </TableCell>
                        <TableCell>
                          <Badge variant="outline">
                            {CATEGORY_OPTIONS.find((c) => c.value === p.category)?.label ?? p.category}
                          </Badge>
                        </TableCell>
                        <TableCell>{p.simType}</TableCell>
                        <TableCell className="text-sm text-muted-foreground">
                          {toCsv(p.connectivity) || "—"}
                        </TableCell>
                        <TableCell className="text-sm text-muted-foreground max-w-[280px] truncate">
                          {toCsv(p.enabledServices) || "—"}
                        </TableCell>
                        <TableCell>
                          {p.isActive ? (
                            <Badge variant="default" className="gap-1">
                              <CheckCircle2 className="h-3 w-3" /> Active
                            </Badge>
                          ) : (
                            <Badge variant="secondary" className="gap-1">
                              <XCircle className="h-3 w-3" /> Inactive
                            </Badge>
                          )}
                          {p.isSystem && (
                            <Badge variant="outline" className="ml-1">System</Badge>
                          )}
                        </TableCell>
                        <TableCell className="text-right">
                          {isOwner ? (
                            <div className="flex justify-end gap-2">
                              <Button size="sm" variant="outline" onClick={() => openEdit(p)} data-testid={`button-edit-${p.code}`}>
                                <Pencil className="h-3 w-3" />
                              </Button>
                              <Button
                                size="sm"
                                variant="outline"
                                disabled={!!p.isSystem}
                                onClick={() => setConfirmDelete(p)}
                                data-testid={`button-delete-${p.code}`}
                                title={p.isSystem ? "System profiles cannot be deleted" : "Delete"}
                              >
                                <Trash2 className="h-3 w-3 text-destructive" />
                              </Button>
                            </div>
                          ) : (
                            <span className="text-xs text-muted-foreground">—</span>
                          )}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto" data-testid="dialog-profile-form">
          <DialogHeader>
            <DialogTitle>{editing ? "Edit Service Profile" : "New Service Profile"}</DialogTitle>
            <DialogDescription>
              Define the Dot provisioning template that plans can be tagged with.
            </DialogDescription>
          </DialogHeader>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <Label>Code *</Label>
              <Input
                value={form.code}
                onChange={(e) => setForm({ ...form, code: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, "_") })}
                placeholder="consumer_mobile_usa"
                disabled={!!editing?.isSystem}
                data-testid="input-code"
              />
            </div>
            <div>
              <Label>Name *</Label>
              <Input
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                placeholder="Consumer Mobile USA"
                data-testid="input-name"
              />
            </div>
          </div>

          <div>
            <Label>Description</Label>
            <Textarea
              value={form.description}
              onChange={(e) => setForm({ ...form, description: e.target.value })}
              rows={2}
              placeholder="Short description of the profile and its Dot template."
            />
          </div>

          <div className="grid grid-cols-3 gap-4">
            <div>
              <Label>Country *</Label>
              <Select value={form.country} onValueChange={(v) => setForm({ ...form, country: v })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {COUNTRY_OPTIONS.map((c) => <SelectItem key={c} value={c}>{c}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>Category</Label>
              <Select
                value={form.category}
                onValueChange={(v) => setForm({ ...form, category: v as ServiceProfile["category"] })}
              >
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {CATEGORY_OPTIONS.map((c) => <SelectItem key={c.value} value={c.value}>{c.label}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>SIM Type</Label>
              <Select
                value={form.simType}
                onValueChange={(v) => setForm({ ...form, simType: v as (typeof SIM_TYPE_OPTIONS)[number] })}
              >
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {SIM_TYPE_OPTIONS.map((s) => <SelectItem key={s} value={s}>{s}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          </div>

          <Separator />

          <div className="space-y-3">
            <p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
              Dot Template (comma-separated)
            </p>
            <div>
              <Label>Enabled Services</Label>
              <Input
                value={form.enabledServices}
                onChange={(e) => setForm({ ...form, enabledServices: e.target.value })}
                placeholder="voice, sms, data, hotspot"
              />
            </div>
            <div>
              <Label>Optional Services</Label>
              <Input
                value={form.optionalServices}
                onChange={(e) => setForm({ ...form, optionalServices: e.target.value })}
                placeholder="intl_roaming, voicemail"
              />
            </div>
            <div>
              <Label>Connectivity</Label>
              <Input
                value={form.connectivity}
                onChange={(e) => setForm({ ...form, connectivity: e.target.value })}
                placeholder="LTE, 5G"
              />
            </div>
          </div>

          <div className="flex items-center justify-between pt-2">
            <div className="flex items-center gap-2">
              <Switch
                checked={form.isActive}
                onCheckedChange={(v) => setForm({ ...form, isActive: v })}
                data-testid="switch-active"
              />
              <Label>Active</Label>
            </div>
            {editing?.isSystem && (
              <Badge variant="outline">System profile — code is locked</Badge>
            )}
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setDialogOpen(false)}>
              <X className="h-4 w-4 mr-1" /> Cancel
            </Button>
            <Button
              onClick={() => {
                if (!form.code.trim() || !form.name.trim()) {
                  toast({ title: "Code and Name are required", variant: "destructive" });
                  return;
                }
                const payload = buildPayload();
                if (editing) updateMut.mutate({ id: editing.id, data: payload });
                else createMut.mutate(payload);
              }}
              disabled={createMut.isPending || updateMut.isPending}
              data-testid="button-save-profile"
            >
              {(createMut.isPending || updateMut.isPending) ? (
                <Loader2 className="h-4 w-4 animate-spin mr-1" />
              ) : (
                <Save className="h-4 w-4 mr-1" />
              )}
              {editing ? "Save Changes" : "Create Profile"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={!!confirmDelete} onOpenChange={(v) => !v && setConfirmDelete(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete service profile?</AlertDialogTitle>
            <AlertDialogDescription>
              This will permanently remove "{confirmDelete?.name}". Plans currently tagged with
              this profile will lose their tag. This cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => confirmDelete && deleteMut.mutate(confirmDelete.id)}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
