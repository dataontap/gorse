import { useMemo, useState } from "react";
import { Link } from "wouter";
import { useQuery, useMutation } from "@tanstack/react-query";
import {
  ArrowLeft,
  CreditCard,
  Plus,
  Pencil,
  Trash2,
  Loader2,
  Search,
  Building2,
  CheckCircle2,
  Star,
  AlertTriangle,
  Banknote,
} from "lucide-react";
import { SiStripe } from "react-icons/si";

import { apiRequest, queryClient } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { useIsPartnerView } from "@/hooks/use-partner-view";

import { Button } from "@/components/ui/button";
import { AdminBackLink } from "@/components/AdminBackLink";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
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
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";

import type { Brand, BrandPaymentMethod } from "@shared/schema";

type MethodType = "stripe" | "offline_invoice";

type FormState = {
  brandId: string;
  methodType: MethodType;
  label: string;
  isDefault: boolean;
  status: "active" | "inactive";
  // Stripe
  stripeCustomerId: string;
  stripePaymentMethodId: string;
  cardBrand: string;
  cardLast4: string;
  cardExpMonth: string;
  cardExpYear: string;
  // Offline
  bankName: string;
  accountLast4: string;
  routingLast4: string;
  wireInstructions: string;
  netTermsDays: string;
  billingEmail: string;
  notes: string;
};

const EMPTY_FORM: FormState = {
  brandId: "",
  methodType: "stripe",
  label: "",
  isDefault: false,
  status: "active",
  stripeCustomerId: "",
  stripePaymentMethodId: "",
  cardBrand: "",
  cardLast4: "",
  cardExpMonth: "",
  cardExpYear: "",
  bankName: "",
  accountLast4: "",
  routingLast4: "",
  wireInstructions: "",
  netTermsDays: "30",
  billingEmail: "",
  notes: "",
};

function pmToForm(pm: BrandPaymentMethod): FormState {
  return {
    brandId: pm.brandId,
    methodType: (pm.methodType ?? "stripe") as MethodType,
    label: pm.label ?? "",
    isDefault: !!pm.isDefault,
    status: (pm.status ?? "active") as "active" | "inactive",
    stripeCustomerId: pm.stripeCustomerId ?? "",
    stripePaymentMethodId: pm.stripePaymentMethodId ?? "",
    cardBrand: pm.cardBrand ?? "",
    cardLast4: pm.cardLast4 ?? "",
    cardExpMonth: pm.cardExpMonth?.toString() ?? "",
    cardExpYear: pm.cardExpYear?.toString() ?? "",
    bankName: pm.bankName ?? "",
    accountLast4: pm.accountLast4 ?? "",
    routingLast4: pm.routingLast4 ?? "",
    wireInstructions: pm.wireInstructions ?? "",
    netTermsDays: pm.netTermsDays?.toString() ?? "",
    billingEmail: pm.billingEmail ?? "",
    notes: pm.notes ?? "",
  };
}

function formToPayload(f: FormState) {
  const base: any = {
    brandId: f.brandId,
    methodType: f.methodType,
    label: f.label || null,
    isDefault: f.isDefault,
    status: f.status,
    notes: f.notes || null,
  };
  if (f.methodType === "stripe") {
    return {
      ...base,
      stripeCustomerId: f.stripeCustomerId || null,
      stripePaymentMethodId: f.stripePaymentMethodId || null,
      cardBrand: f.cardBrand || null,
      cardLast4: f.cardLast4 || null,
      cardExpMonth: f.cardExpMonth ? parseInt(f.cardExpMonth, 10) : null,
      cardExpYear: f.cardExpYear ? parseInt(f.cardExpYear, 10) : null,
      // Clear offline fields
      bankName: null,
      accountLast4: null,
      routingLast4: null,
      wireInstructions: null,
      netTermsDays: null,
      billingEmail: f.billingEmail || null,
    };
  }
  return {
    ...base,
    bankName: f.bankName || null,
    accountLast4: f.accountLast4 || null,
    routingLast4: f.routingLast4 || null,
    wireInstructions: f.wireInstructions || null,
    netTermsDays: f.netTermsDays ? parseInt(f.netTermsDays, 10) : null,
    billingEmail: f.billingEmail || null,
    // Clear stripe fields
    stripeCustomerId: null,
    stripePaymentMethodId: null,
    cardBrand: null,
    cardLast4: null,
    cardExpMonth: null,
    cardExpYear: null,
  };
}

function methodBadge(type: string) {
  if (type === "stripe") {
    return (
      <Badge className="bg-[#635bff]/10 text-[#635bff] border-[#635bff]/30 hover:bg-[#635bff]/10">
        <SiStripe className="h-3 w-3 mr-1" /> Stripe
      </Badge>
    );
  }
  return (
    <Badge variant="outline" className="text-amber-700 border-amber-300">
      <Banknote className="h-3 w-3 mr-1" /> Offline Invoice
    </Badge>
  );
}

export function BrandPaymentMethodsPanel({ embedded = false }: { embedded?: boolean }) {
  const { toast } = useToast();
  // Dot configures how each brand pays for wholesale usage. Partners see their
  // billing arrangement read-only and cannot add, edit, or remove methods.
  const isPartner = useIsPartnerView();
  const [search, setSearch] = useState("");
  const [brandFilter, setBrandFilter] = useState<string>("all");
  const [typeFilter, setTypeFilter] = useState<string>("all");
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<BrandPaymentMethod | null>(null);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [deleteTarget, setDeleteTarget] = useState<BrandPaymentMethod | null>(null);

  const { data: methods = [], isLoading } = useQuery<BrandPaymentMethod[]>({
    queryKey: ["/api/admin/brand-payment-methods"],
  });
  const { data: brands = [] } = useQuery<Brand[]>({ queryKey: ["/api/admin/brands"] });
  const { data: stripeStatus } = useQuery<{ configured: boolean; hasPublicKey: boolean }>({
    queryKey: ["/api/admin/stripe/config-status"],
  });

  const brandsById = useMemo(() => {
    const map = new Map<string, Brand>();
    for (const b of brands) map.set(b.id, b);
    return map;
  }, [brands]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return methods.filter((m) => {
      if (brandFilter !== "all" && m.brandId !== brandFilter) return false;
      if (typeFilter !== "all" && m.methodType !== typeFilter) return false;
      if (!q) return true;
      const brandName = brandsById.get(m.brandId)?.name?.toLowerCase() ?? "";
      return (
        brandName.includes(q) ||
        (m.label ?? "").toLowerCase().includes(q) ||
        (m.cardLast4 ?? "").includes(q) ||
        (m.bankName ?? "").toLowerCase().includes(q)
      );
    });
  }, [methods, brandsById, search, brandFilter, typeFilter]);

  function openCreate() {
    setEditing(null);
    setForm(EMPTY_FORM);
    setDialogOpen(true);
  }

  function openEdit(m: BrandPaymentMethod) {
    setEditing(m);
    setForm(pmToForm(m));
    setDialogOpen(true);
  }

  const saveMutation = useMutation({
    mutationFn: async () => {
      if (!form.brandId) throw new Error("Brand is required");
      const payload = formToPayload(form);
      if (editing) {
        return apiRequest("PUT", `/api/admin/brand-payment-methods/${editing.id}`, payload);
      }
      return apiRequest("POST", "/api/admin/brand-payment-methods", payload);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/brand-payment-methods"] });
      setDialogOpen(false);
      toast({ title: editing ? "Payment method updated" : "Payment method added" });
    },
    onError: (err: Error) => {
      toast({ title: "Save failed", description: err.message, variant: "destructive" });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async (id: string) =>
      apiRequest("DELETE", `/api/admin/brand-payment-methods/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/brand-payment-methods"] });
      setDeleteTarget(null);
      toast({ title: "Payment method removed" });
    },
    onError: (err: Error) => {
      toast({ title: "Delete failed", description: err.message, variant: "destructive" });
    },
  });

  return (
    <div className={embedded ? "" : "min-h-screen bg-background"}>
      <div className={embedded ? "" : "container mx-auto px-4 py-8 max-w-7xl"}>
        {!embedded && (
          <div className="mb-4">
            <AdminBackLink variant="ghost" />
          </div>
        )}

        <div className="flex items-center justify-between mb-6 flex-wrap gap-4">
          <div className="flex items-center gap-3">
            <CreditCard className={embedded ? "h-6 w-6 text-emerald-600" : "h-8 w-8 text-emerald-600"} />
            <div>
              <h1 className={embedded ? "text-2xl font-bold tracking-tight" : "text-3xl font-bold tracking-tight"}>Brand Payment Methods</h1>
              <p className="text-muted-foreground">
                How partner brands pay Dot for wholesale usage. Choose Stripe auto-charge or offline invoicing per brand.
              </p>
            </div>
          </div>
          {!isPartner && (
            <Button onClick={openCreate} data-testid="button-add-payment-method">
              <Plus className="h-4 w-4 mr-2" /> Add Payment Method
            </Button>
          )}
        </div>

        {stripeStatus && !stripeStatus.configured && (
          <Card className="mb-6 border-amber-300 bg-amber-50 dark:bg-amber-950/20">
            <CardContent className="p-4 flex items-start gap-3">
              <AlertTriangle className="h-5 w-5 text-amber-600 shrink-0 mt-0.5" />
              <div className="text-sm">
                <p className="font-medium text-amber-900 dark:text-amber-200">
                  Stripe is not configured
                </p>
                <p className="text-amber-800/80 dark:text-amber-200/80 mt-1">
                  You can still record Stripe customer/payment-method IDs manually, but auto-charging is disabled until <code className="bg-amber-100 dark:bg-amber-900 px-1 rounded">STRIPE_SECRET_KEY</code> is set in environment variables.
                </p>
              </div>
            </CardContent>
          </Card>
        )}

        <Card className="mb-6">
          <CardContent className="p-4">
            <div className="grid gap-3 md:grid-cols-3">
              <div className="relative">
                <Search className="absolute left-2 top-2.5 h-4 w-4 text-muted-foreground" />
                <Input
                  placeholder="Search by brand, label, last 4…"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  className="pl-8"
                />
              </div>
              <Select value={brandFilter} onValueChange={setBrandFilter}>
                <SelectTrigger>
                  <SelectValue placeholder="All brands" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All brands</SelectItem>
                  {brands.map((b) => (
                    <SelectItem key={b.id} value={b.id}>
                      {b.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Select value={typeFilter} onValueChange={setTypeFilter}>
                <SelectTrigger>
                  <SelectValue placeholder="All types" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All types</SelectItem>
                  <SelectItem value="stripe">Stripe</SelectItem>
                  <SelectItem value="offline_invoice">Offline Invoice</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-lg">
              Payment Methods <Badge variant="outline" className="ml-2">{filtered.length}</Badge>
            </CardTitle>
            <CardDescription>
              One default method per brand is used for billing. Inactive methods are kept for record but not used.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {isLoading ? (
              <div className="space-y-2">
                {Array.from({ length: 4 }).map((_, i) => (
                  <Skeleton key={i} className="h-12 w-full" />
                ))}
              </div>
            ) : filtered.length === 0 ? (
              <div className="text-center py-12 text-muted-foreground">
                <CreditCard className="h-10 w-10 mx-auto mb-3 opacity-40" />
                <p>No payment methods recorded yet.</p>
                <Button variant="outline" size="sm" className="mt-4" onClick={openCreate}>
                  <Plus className="h-4 w-4 mr-2" /> Add the first one
                </Button>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Brand</TableHead>
                      <TableHead>Type</TableHead>
                      <TableHead>Label</TableHead>
                      <TableHead>Details</TableHead>
                      <TableHead>NET Terms</TableHead>
                      <TableHead>Default</TableHead>
                      <TableHead>Status</TableHead>
                      {!isPartner && <TableHead className="text-right">Actions</TableHead>}
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {filtered.map((m) => {
                      const brand = brandsById.get(m.brandId);
                      return (
                        <TableRow key={m.id}>
                          <TableCell>
                            <span className="inline-flex items-center gap-1.5 font-medium">
                              <Building2 className="h-3.5 w-3.5 text-muted-foreground" />
                              {brand?.name ?? "—"}
                            </span>
                          </TableCell>
                          <TableCell>{methodBadge(m.methodType)}</TableCell>
                          <TableCell className="text-sm">{m.label ?? "—"}</TableCell>
                          <TableCell className="text-xs font-mono">
                            {m.methodType === "stripe" ? (
                              m.cardLast4 ? (
                                <>
                                  {m.cardBrand ?? "card"} •••• {m.cardLast4}
                                  {m.cardExpMonth && m.cardExpYear && (
                                    <span className="text-muted-foreground ml-1">
                                      ({String(m.cardExpMonth).padStart(2, "0")}/{m.cardExpYear})
                                    </span>
                                  )}
                                </>
                              ) : m.stripeCustomerId ? (
                                <span className="text-muted-foreground">{m.stripeCustomerId}</span>
                              ) : (
                                <span className="text-muted-foreground">—</span>
                              )
                            ) : (
                              <>
                                {m.bankName ?? ""}
                                {m.accountLast4 && (
                                  <>
                                    {" "}
                                    •••• {m.accountLast4}
                                  </>
                                )}
                              </>
                            )}
                          </TableCell>
                          <TableCell className="text-sm">
                            {m.netTermsDays ? `NET ${m.netTermsDays}` : "—"}
                          </TableCell>
                          <TableCell>
                            {m.isDefault ? (
                              <Star className="h-4 w-4 text-amber-500 fill-amber-500" />
                            ) : null}
                          </TableCell>
                          <TableCell>
                            {m.status === "active" ? (
                              <Badge className="bg-green-100 text-green-800 border-green-300 hover:bg-green-100">
                                <CheckCircle2 className="h-3 w-3 mr-1" /> Active
                              </Badge>
                            ) : (
                              <Badge variant="outline" className="text-muted-foreground">
                                Inactive
                              </Badge>
                            )}
                          </TableCell>
                          {!isPartner && (
                            <TableCell className="text-right">
                              <Button variant="ghost" size="icon" onClick={() => openEdit(m)}>
                                <Pencil className="h-4 w-4" />
                              </Button>
                              <Button
                                variant="ghost"
                                size="icon"
                                onClick={() => setDeleteTarget(m)}
                              >
                                <Trash2 className="h-4 w-4 text-red-500" />
                              </Button>
                            </TableCell>
                          )}
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>
            )}
          </CardContent>
        </Card>

        {/* Edit/Create dialog */}
        <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
          <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle>
                {editing ? "Edit Payment Method" : "Add Brand Payment Method"}
              </DialogTitle>
              <DialogDescription>
                Choose Stripe (auto-charge) or Offline Invoice (NET terms with wire/ACH) for this brand.
              </DialogDescription>
            </DialogHeader>

            <div className="grid gap-4 py-2">
              <div className="grid grid-cols-2 gap-4">
                <div className="grid gap-2">
                  <Label>Brand *</Label>
                  <Select
                    value={form.brandId}
                    onValueChange={(v) => setForm({ ...form, brandId: v })}
                    disabled={!!editing}
                  >
                    <SelectTrigger>
                      <SelectValue placeholder="Select brand" />
                    </SelectTrigger>
                    <SelectContent>
                      {brands.map((b) => (
                        <SelectItem key={b.id} value={b.id}>
                          {b.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="grid gap-2">
                  <Label>Method Type *</Label>
                  <Select
                    value={form.methodType}
                    onValueChange={(v) => setForm({ ...form, methodType: v as MethodType })}
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="stripe">Stripe — auto-charge</SelectItem>
                      <SelectItem value="offline_invoice">Offline Invoice — NET terms</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>

              <div className="grid gap-2">
                <Label htmlFor="pm-label">Label</Label>
                <Input
                  id="pm-label"
                  value={form.label}
                  onChange={(e) => setForm({ ...form, label: e.target.value })}
                  placeholder={
                    form.methodType === "stripe" ? "Primary AmEx" : "Wire NET 30 — Finance"
                  }
                />
              </div>

              {form.methodType === "stripe" ? (
                <div className="border-t pt-4 space-y-4">
                  <h3 className="text-sm font-semibold text-muted-foreground uppercase tracking-wide">
                    Stripe Details
                  </h3>
                  <div className="grid grid-cols-2 gap-4">
                    <div className="grid gap-2">
                      <Label htmlFor="pm-stripe-cust">Stripe Customer ID</Label>
                      <Input
                        id="pm-stripe-cust"
                        value={form.stripeCustomerId}
                        onChange={(e) =>
                          setForm({ ...form, stripeCustomerId: e.target.value })
                        }
                        placeholder="cus_…"
                      />
                    </div>
                    <div className="grid gap-2">
                      <Label htmlFor="pm-stripe-pm">Stripe Payment Method ID</Label>
                      <Input
                        id="pm-stripe-pm"
                        value={form.stripePaymentMethodId}
                        onChange={(e) =>
                          setForm({ ...form, stripePaymentMethodId: e.target.value })
                        }
                        placeholder="pm_…"
                      />
                    </div>
                  </div>
                  <div className="grid grid-cols-4 gap-4">
                    <div className="grid gap-2">
                      <Label>Card Brand</Label>
                      <Input
                        value={form.cardBrand}
                        onChange={(e) => setForm({ ...form, cardBrand: e.target.value })}
                        placeholder="Visa"
                      />
                    </div>
                    <div className="grid gap-2">
                      <Label>Last 4</Label>
                      <Input
                        value={form.cardLast4}
                        onChange={(e) => setForm({ ...form, cardLast4: e.target.value })}
                        placeholder="4242"
                        maxLength={4}
                      />
                    </div>
                    <div className="grid gap-2">
                      <Label>Exp Month</Label>
                      <Input
                        type="number"
                        min="1"
                        max="12"
                        value={form.cardExpMonth}
                        onChange={(e) => setForm({ ...form, cardExpMonth: e.target.value })}
                        placeholder="MM"
                      />
                    </div>
                    <div className="grid gap-2">
                      <Label>Exp Year</Label>
                      <Input
                        type="number"
                        min="2024"
                        max="2099"
                        value={form.cardExpYear}
                        onChange={(e) => setForm({ ...form, cardExpYear: e.target.value })}
                        placeholder="YYYY"
                      />
                    </div>
                  </div>
                </div>
              ) : (
                <div className="border-t pt-4 space-y-4">
                  <h3 className="text-sm font-semibold text-muted-foreground uppercase tracking-wide">
                    Offline Invoice Details
                  </h3>
                  <div className="grid grid-cols-2 gap-4">
                    <div className="grid gap-2">
                      <Label>Bank Name</Label>
                      <Input
                        value={form.bankName}
                        onChange={(e) => setForm({ ...form, bankName: e.target.value })}
                        placeholder="JPMorgan Chase"
                      />
                    </div>
                    <div className="grid gap-2">
                      <Label>NET Terms (days)</Label>
                      <Input
                        type="number"
                        min="0"
                        max="365"
                        value={form.netTermsDays}
                        onChange={(e) => setForm({ ...form, netTermsDays: e.target.value })}
                        placeholder="30"
                      />
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-4">
                    <div className="grid gap-2">
                      <Label>Account Last 4</Label>
                      <Input
                        value={form.accountLast4}
                        onChange={(e) => setForm({ ...form, accountLast4: e.target.value })}
                        placeholder="1234"
                        maxLength={4}
                      />
                    </div>
                    <div className="grid gap-2">
                      <Label>Routing Last 4</Label>
                      <Input
                        value={form.routingLast4}
                        onChange={(e) => setForm({ ...form, routingLast4: e.target.value })}
                        placeholder="5678"
                        maxLength={4}
                      />
                    </div>
                  </div>
                  <div className="grid gap-2">
                    <Label>Wire Instructions</Label>
                    <Textarea
                      value={form.wireInstructions}
                      onChange={(e) =>
                        setForm({ ...form, wireInstructions: e.target.value })
                      }
                      placeholder="SWIFT, intermediary bank, beneficiary details…"
                      rows={3}
                    />
                  </div>
                </div>
              )}

              <div className="border-t pt-4 grid grid-cols-2 gap-4">
                <div className="grid gap-2">
                  <Label>Billing Email</Label>
                  <Input
                    type="email"
                    value={form.billingEmail}
                    onChange={(e) => setForm({ ...form, billingEmail: e.target.value })}
                    placeholder="ap@brand.com"
                  />
                </div>
                <div className="grid gap-2">
                  <Label>Status</Label>
                  <Select
                    value={form.status}
                    onValueChange={(v) =>
                      setForm({ ...form, status: v as "active" | "inactive" })
                    }
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="active">Active</SelectItem>
                      <SelectItem value="inactive">Inactive</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>

              <div className="flex items-center gap-3">
                <Switch
                  id="pm-default"
                  checked={form.isDefault}
                  onCheckedChange={(checked) => setForm({ ...form, isDefault: checked })}
                />
                <Label htmlFor="pm-default" className="cursor-pointer">
                  Make this the default payment method for this brand
                </Label>
              </div>

              <div className="grid gap-2">
                <Label>Notes</Label>
                <Textarea
                  value={form.notes}
                  onChange={(e) => setForm({ ...form, notes: e.target.value })}
                  placeholder="Internal notes…"
                  rows={2}
                />
              </div>
            </div>

            <DialogFooter>
              <Button variant="outline" onClick={() => setDialogOpen(false)}>
                Cancel
              </Button>
              <Button onClick={() => saveMutation.mutate()} disabled={saveMutation.isPending}>
                {saveMutation.isPending && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
                {editing ? "Save Changes" : "Add Payment Method"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        {/* Delete confirmation */}
        <Dialog open={!!deleteTarget} onOpenChange={(o) => !o && setDeleteTarget(null)}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Remove payment method?</DialogTitle>
              <DialogDescription>
                This will permanently remove this payment method record. The brand will need a new
                default if this one was active.
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button variant="outline" onClick={() => setDeleteTarget(null)}>
                Cancel
              </Button>
              <Button
                variant="destructive"
                onClick={() => deleteTarget && deleteMutation.mutate(deleteTarget.id)}
                disabled={deleteMutation.isPending}
              >
                {deleteMutation.isPending && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
                Remove
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>
    </div>
  );
}

// Standalone admin page (route) — the panel is also embedded as the
// "Payment Methods" tab inside Brand Management.
export default function AdminPaymentMethods() {
  return <BrandPaymentMethodsPanel />;
}
