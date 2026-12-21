import { useMemo, useRef, useState } from "react";
import { Link } from "wouter";
import { useQuery, useMutation } from "@tanstack/react-query";
import {
  ArrowLeft,
  FileSignature,
  Plus,
  Pencil,
  Trash2,
  Upload,
  FileText,
  Download,
  Loader2,
  Search,
  Building2,
  CheckCircle2,
  Clock,
  XCircle,
  AlertTriangle,
} from "lucide-react";

import { apiRequest, queryClient } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { useIsPartnerView } from "@/hooks/use-partner-view";

import { Button } from "@/components/ui/button";
import { AdminBackLink } from "@/components/AdminBackLink";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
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

import type { Brand, WholesaleContract } from "@shared/schema";

type Status = "draft" | "active" | "expired" | "terminated";

const STATUSES: { value: Status; label: string }[] = [
  { value: "draft", label: "Draft" },
  { value: "active", label: "Active" },
  { value: "expired", label: "Expired" },
  { value: "terminated", label: "Terminated" },
];

const CONTRACT_TYPES = [
  { value: "standard", label: "Standard" },
  { value: "postpaid", label: "Postpaid" },
  { value: "prepaid", label: "Prepaid" },
  { value: "enterprise", label: "Enterprise" },
];

function statusBadge(status: string | null | undefined) {
  const s = (status ?? "draft") as Status;
  switch (s) {
    case "active":
      return (
        <Badge className="bg-green-100 text-green-800 border-green-300 hover:bg-green-100">
          <CheckCircle2 className="h-3 w-3 mr-1" /> Active
        </Badge>
      );
    case "draft":
      return (
        <Badge variant="outline" className="text-amber-700 border-amber-300">
          <Clock className="h-3 w-3 mr-1" /> Draft
        </Badge>
      );
    case "expired":
      return (
        <Badge variant="outline" className="text-muted-foreground">
          <AlertTriangle className="h-3 w-3 mr-1" /> Expired
        </Badge>
      );
    case "terminated":
      return (
        <Badge variant="outline" className="text-red-700 border-red-300">
          <XCircle className="h-3 w-3 mr-1" /> Terminated
        </Badge>
      );
    default:
      return <Badge variant="outline">{status}</Badge>;
  }
}

function centsToDollars(c: number | null | undefined): string {
  if (c === null || c === undefined) return "";
  return (c / 100).toFixed(2);
}

function dollarsToCents(s: string): number | null {
  const n = parseFloat(s);
  if (!Number.isFinite(n)) return null;
  return Math.round(n * 100);
}

type FormState = {
  name: string;
  brandId: string;
  contractType: string;
  status: Status;
  effectiveDate: string;
  expirationDate: string;
  costPerGb: string;
  monthlyAccessFee: string;
  overageRate: string;
  currency: string;
  signedAt: string;
  signedByName: string;
  signedByTitle: string;
  notes: string;
};

const EMPTY_FORM: FormState = {
  name: "",
  brandId: "",
  contractType: "standard",
  status: "draft",
  effectiveDate: "",
  expirationDate: "",
  costPerGb: "",
  monthlyAccessFee: "",
  overageRate: "",
  currency: "USD",
  signedAt: "",
  signedByName: "",
  signedByTitle: "",
  notes: "",
};

function contractToForm(c: WholesaleContract): FormState {
  return {
    name: c.name ?? "",
    brandId: c.brandId ?? "",
    contractType: c.contractType ?? "standard",
    status: (c.status ?? "draft") as Status,
    effectiveDate: c.effectiveDate ?? "",
    expirationDate: c.expirationDate ?? "",
    costPerGb: centsToDollars(c.costPerGbCents),
    monthlyAccessFee: centsToDollars(c.monthlyAccessFeeCents),
    overageRate: centsToDollars(c.overageRateCents),
    currency: c.currency ?? "USD",
    signedAt: c.signedAt ? new Date(c.signedAt).toISOString().slice(0, 10) : "",
    signedByName: c.signedByName ?? "",
    signedByTitle: c.signedByTitle ?? "",
    notes: c.notes ?? "",
  };
}

function formToPayload(f: FormState) {
  return {
    name: f.name.trim(),
    brandId: f.brandId || null,
    contractType: f.contractType,
    status: f.status,
    effectiveDate: f.effectiveDate || null,
    expirationDate: f.expirationDate || null,
    costPerGbCents: f.costPerGb ? dollarsToCents(f.costPerGb) : null,
    monthlyAccessFeeCents: f.monthlyAccessFee ? dollarsToCents(f.monthlyAccessFee) : null,
    overageRateCents: f.overageRate ? dollarsToCents(f.overageRate) : null,
    currency: f.currency || "USD",
    signedAt: f.signedAt ? new Date(f.signedAt).toISOString() : null,
    signedByName: f.signedByName || null,
    signedByTitle: f.signedByTitle || null,
    notes: f.notes || null,
  };
}

export default function AdminWholesaleContracts() {
  const { toast } = useToast();
  // Partners view their Dot agreements read-only — they can open the signed
  // PDFs but cannot create, edit, delete, or change attached documents.
  const isPartner = useIsPartnerView();
  const [search, setSearch] = useState("");
  const [brandFilter, setBrandFilter] = useState<string>("all");
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<WholesaleContract | null>(null);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [deleteTarget, setDeleteTarget] = useState<WholesaleContract | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [uploadingId, setUploadingId] = useState<string | null>(null);

  const { data: contracts = [], isLoading } = useQuery<WholesaleContract[]>({
    queryKey: ["/api/admin/wholesale-contracts"],
  });
  const { data: brands = [] } = useQuery<Brand[]>({ queryKey: ["/api/admin/brands"] });

  const brandsById = useMemo(() => {
    const map = new Map<string, Brand>();
    for (const b of brands) map.set(b.id, b);
    return map;
  }, [brands]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return contracts.filter((c) => {
      if (brandFilter !== "all" && c.brandId !== brandFilter) return false;
      if (statusFilter !== "all" && c.status !== statusFilter) return false;
      if (!q) return true;
      const brandName = c.brandId ? brandsById.get(c.brandId)?.name?.toLowerCase() ?? "" : "";
      return (
        c.name.toLowerCase().includes(q) ||
        brandName.includes(q) ||
        (c.notes ?? "").toLowerCase().includes(q)
      );
    });
  }, [contracts, brandsById, search, brandFilter, statusFilter]);

  function openCreate() {
    setEditing(null);
    setForm(EMPTY_FORM);
    setDialogOpen(true);
  }

  function openEdit(c: WholesaleContract) {
    setEditing(c);
    setForm(contractToForm(c));
    setDialogOpen(true);
  }

  const saveMutation = useMutation({
    mutationFn: async () => {
      const payload = formToPayload(form);
      if (!payload.name) throw new Error("Contract name is required");
      if (editing) {
        return apiRequest("PUT", `/api/admin/wholesale-contracts/${editing.id}`, payload);
      }
      return apiRequest("POST", "/api/admin/wholesale-contracts", payload);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/wholesale-contracts"] });
      setDialogOpen(false);
      toast({ title: editing ? "Contract updated" : "Contract created" });
    },
    onError: (err: Error) => {
      toast({ title: "Save failed", description: err.message, variant: "destructive" });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async (id: string) =>
      apiRequest("DELETE", `/api/admin/wholesale-contracts/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/wholesale-contracts"] });
      setDeleteTarget(null);
      toast({ title: "Contract deleted" });
    },
    onError: (err: Error) => {
      toast({ title: "Delete failed", description: err.message, variant: "destructive" });
    },
  });

  const removeDocMutation = useMutation({
    mutationFn: async (id: string) =>
      apiRequest("DELETE", `/api/admin/wholesale-contracts/${id}/document`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/wholesale-contracts"] });
      toast({ title: "Document removed" });
    },
    onError: (err: Error) => {
      toast({ title: "Remove failed", description: err.message, variant: "destructive" });
    },
  });

  async function uploadDocument(contractId: string, file: File) {
    setUploadingId(contractId);
    try {
      const fd = new FormData();
      fd.append("document", file);
      const res = await fetch(`/api/admin/wholesale-contracts/${contractId}/document`, {
        method: "POST",
        credentials: "include",
        body: fd,
      });
      if (!res.ok) {
        const text = await res.text();
        throw new Error(text || `Upload failed (${res.status})`);
      }
      queryClient.invalidateQueries({ queryKey: ["/api/admin/wholesale-contracts"] });
      toast({ title: "Document uploaded" });
    } catch (e: any) {
      toast({ title: "Upload failed", description: e.message, variant: "destructive" });
    } finally {
      setUploadingId(null);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  }

  return (
    <div className="min-h-screen bg-background">
      <div className="container mx-auto px-4 py-8 max-w-7xl">
        <div className="mb-4">
          <AdminBackLink variant="ghost" />
        </div>

        <div className="flex items-center justify-between mb-6 flex-wrap gap-4">
          <div className="flex items-center gap-3">
            <FileSignature className="h-8 w-8 text-indigo-600" />
            <div>
              <h1 className="text-3xl font-bold tracking-tight">Wholesale Contracts</h1>
              <p className="text-muted-foreground">
                Manage agreements between Dot and partner brands — rates, terms, signatures, and signed PDFs.
              </p>
            </div>
          </div>
          {!isPartner && (
            <Button onClick={openCreate} data-testid="button-create-contract">
              <Plus className="h-4 w-4 mr-2" /> New Contract
            </Button>
          )}
        </div>

        <Card className="mb-6">
          <CardContent className="p-4">
            <div className="grid gap-3 md:grid-cols-3">
              <div className="relative">
                <Search className="absolute left-2 top-2.5 h-4 w-4 text-muted-foreground" />
                <Input
                  placeholder="Search by name, brand, notes…"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  className="pl-8"
                  data-testid="input-search-contracts"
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
              <Select value={statusFilter} onValueChange={setStatusFilter}>
                <SelectTrigger>
                  <SelectValue placeholder="All statuses" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All statuses</SelectItem>
                  {STATUSES.map((s) => (
                    <SelectItem key={s.value} value={s.value}>
                      {s.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-lg">
              Contracts <Badge variant="outline" className="ml-2">{filtered.length}</Badge>
            </CardTitle>
            <CardDescription>
              Each contract attaches monetary terms and a signed document to a brand.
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
                <FileSignature className="h-10 w-10 mx-auto mb-3 opacity-40" />
                <p>No contracts match your filters.</p>
                {!isPartner && (
                  <Button variant="outline" size="sm" className="mt-4" onClick={openCreate}>
                    <Plus className="h-4 w-4 mr-2" /> Create the first one
                  </Button>
                )}
              </div>
            ) : (
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Name</TableHead>
                      <TableHead>Brand</TableHead>
                      <TableHead>Type</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead>Term</TableHead>
                      <TableHead>Cost / GB</TableHead>
                      <TableHead>Signed</TableHead>
                      <TableHead>Document</TableHead>
                      {!isPartner && <TableHead className="text-right">Actions</TableHead>}
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {filtered.map((c) => {
                      const brand = c.brandId ? brandsById.get(c.brandId) : null;
                      return (
                        <TableRow key={c.id} data-testid={`row-contract-${c.id}`}>
                          <TableCell className="font-medium">{c.name}</TableCell>
                          <TableCell>
                            {brand ? (
                              <span className="inline-flex items-center gap-1.5">
                                <Building2 className="h-3.5 w-3.5 text-muted-foreground" />
                                {brand.name}
                              </span>
                            ) : (
                              <span className="text-xs text-muted-foreground">— unassigned —</span>
                            )}
                          </TableCell>
                          <TableCell className="capitalize">{c.contractType}</TableCell>
                          <TableCell>{statusBadge(c.status)}</TableCell>
                          <TableCell className="text-xs text-muted-foreground">
                            {c.effectiveDate || "—"} → {c.expirationDate || "open"}
                          </TableCell>
                          <TableCell>
                            {c.costPerGbCents !== null && c.costPerGbCents !== undefined ? (
                              <span className="font-mono text-sm">
                                {c.currency ?? "USD"} ${centsToDollars(c.costPerGbCents)}
                              </span>
                            ) : (
                              <span className="text-xs text-muted-foreground">—</span>
                            )}
                          </TableCell>
                          <TableCell className="text-xs">
                            {c.signedAt ? (
                              <span>
                                {new Date(c.signedAt).toLocaleDateString()}
                                {c.signedByName ? ` · ${c.signedByName}` : ""}
                              </span>
                            ) : (
                              <span className="text-muted-foreground">Not signed</span>
                            )}
                          </TableCell>
                          <TableCell>
                            {c.documentUrl ? (
                              <div className="flex items-center gap-1">
                                <a href={c.documentUrl} target="_blank" rel="noreferrer">
                                  <Button variant="ghost" size="sm" className="h-7 px-2">
                                    <FileText className="h-3.5 w-3.5 mr-1" />
                                    <span className="truncate max-w-[120px]">
                                      {c.documentFilename ?? "PDF"}
                                    </span>
                                  </Button>
                                </a>
                                {!isPartner && (
                                  <Button
                                    variant="ghost"
                                    size="icon"
                                    className="h-7 w-7"
                                    title="Remove document"
                                    onClick={() => removeDocMutation.mutate(c.id)}
                                  >
                                    <Trash2 className="h-3.5 w-3.5 text-muted-foreground" />
                                  </Button>
                                )}
                              </div>
                            ) : isPartner ? (
                              <span className="text-xs text-muted-foreground">—</span>
                            ) : (
                              <Button
                                variant="outline"
                                size="sm"
                                className="h-7"
                                onClick={() => {
                                  if (!fileInputRef.current) return;
                                  fileInputRef.current.dataset.contractId = c.id;
                                  fileInputRef.current.click();
                                }}
                                disabled={uploadingId === c.id}
                              >
                                {uploadingId === c.id ? (
                                  <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" />
                                ) : (
                                  <Upload className="h-3.5 w-3.5 mr-1" />
                                )}
                                Upload PDF
                              </Button>
                            )}
                          </TableCell>
                          {!isPartner && (
                            <TableCell className="text-right">
                              <Button
                                variant="ghost"
                                size="icon"
                                onClick={() => openEdit(c)}
                                data-testid={`button-edit-${c.id}`}
                              >
                                <Pencil className="h-4 w-4" />
                              </Button>
                              <Button
                                variant="ghost"
                                size="icon"
                                onClick={() => setDeleteTarget(c)}
                                data-testid={`button-delete-${c.id}`}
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

        <input
          ref={fileInputRef}
          type="file"
          accept="application/pdf"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            const cid = e.target.dataset.contractId;
            if (file && cid) uploadDocument(cid, file);
          }}
        />

        {/* Edit / Create dialog */}
        <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
          <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle>{editing ? "Edit Contract" : "New Wholesale Contract"}</DialogTitle>
              <DialogDescription>
                Capture the agreement between Dot and a partner brand. Upload the signed PDF after saving.
              </DialogDescription>
            </DialogHeader>

            <div className="grid gap-4 py-2">
              <div className="grid gap-2">
                <Label htmlFor="contract-name">Contract Name *</Label>
                <Input
                  id="contract-name"
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                  placeholder="e.g. Acme MVNO Postpaid 2026"
                  data-testid="input-contract-name"
                />
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div className="grid gap-2">
                  <Label htmlFor="contract-brand">Brand</Label>
                  <Select
                    value={form.brandId}
                    onValueChange={(v) => setForm({ ...form, brandId: v })}
                  >
                    <SelectTrigger id="contract-brand">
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
                  <Label htmlFor="contract-type">Contract Type</Label>
                  <Select
                    value={form.contractType}
                    onValueChange={(v) => setForm({ ...form, contractType: v })}
                  >
                    <SelectTrigger id="contract-type">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {CONTRACT_TYPES.map((t) => (
                        <SelectItem key={t.value} value={t.value}>
                          {t.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>

              <div className="grid grid-cols-3 gap-4">
                <div className="grid gap-2">
                  <Label htmlFor="contract-status">Status</Label>
                  <Select
                    value={form.status}
                    onValueChange={(v) => setForm({ ...form, status: v as Status })}
                  >
                    <SelectTrigger id="contract-status">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {STATUSES.map((s) => (
                        <SelectItem key={s.value} value={s.value}>
                          {s.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="grid gap-2">
                  <Label htmlFor="contract-effective">Effective Date</Label>
                  <Input
                    id="contract-effective"
                    type="date"
                    value={form.effectiveDate}
                    onChange={(e) => setForm({ ...form, effectiveDate: e.target.value })}
                  />
                </div>
                <div className="grid gap-2">
                  <Label htmlFor="contract-expiration">Expiration Date</Label>
                  <Input
                    id="contract-expiration"
                    type="date"
                    value={form.expirationDate}
                    onChange={(e) => setForm({ ...form, expirationDate: e.target.value })}
                  />
                </div>
              </div>

              <div className="border-t pt-4">
                <h3 className="text-sm font-semibold mb-3 text-muted-foreground uppercase tracking-wide">
                  Rate Card
                </h3>
                <div className="grid grid-cols-4 gap-4">
                  <div className="grid gap-2">
                    <Label>Currency</Label>
                    <Select
                      value={form.currency}
                      onValueChange={(v) => setForm({ ...form, currency: v })}
                    >
                      <SelectTrigger>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="USD">USD</SelectItem>
                        <SelectItem value="EUR">EUR</SelectItem>
                        <SelectItem value="GBP">GBP</SelectItem>
                        <SelectItem value="CAD">CAD</SelectItem>
                        <SelectItem value="MXN">MXN</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="grid gap-2">
                    <Label htmlFor="cost-per-gb">Cost / GB</Label>
                    <Input
                      id="cost-per-gb"
                      type="number"
                      step="0.01"
                      min="0"
                      placeholder="0.00"
                      value={form.costPerGb}
                      onChange={(e) => setForm({ ...form, costPerGb: e.target.value })}
                    />
                  </div>
                  <div className="grid gap-2">
                    <Label htmlFor="monthly-fee">Monthly Access Fee</Label>
                    <Input
                      id="monthly-fee"
                      type="number"
                      step="0.01"
                      min="0"
                      placeholder="0.00"
                      value={form.monthlyAccessFee}
                      onChange={(e) =>
                        setForm({ ...form, monthlyAccessFee: e.target.value })
                      }
                    />
                  </div>
                  <div className="grid gap-2">
                    <Label htmlFor="overage-rate">Overage / GB</Label>
                    <Input
                      id="overage-rate"
                      type="number"
                      step="0.01"
                      min="0"
                      placeholder="0.00"
                      value={form.overageRate}
                      onChange={(e) => setForm({ ...form, overageRate: e.target.value })}
                    />
                  </div>
                </div>
              </div>

              <div className="border-t pt-4">
                <h3 className="text-sm font-semibold mb-3 text-muted-foreground uppercase tracking-wide">
                  Signature
                </h3>
                <div className="grid grid-cols-3 gap-4">
                  <div className="grid gap-2">
                    <Label htmlFor="signed-at">Signed Date</Label>
                    <Input
                      id="signed-at"
                      type="date"
                      value={form.signedAt}
                      onChange={(e) => setForm({ ...form, signedAt: e.target.value })}
                    />
                  </div>
                  <div className="grid gap-2">
                    <Label htmlFor="signed-by-name">Signed By (Name)</Label>
                    <Input
                      id="signed-by-name"
                      value={form.signedByName}
                      onChange={(e) => setForm({ ...form, signedByName: e.target.value })}
                      placeholder="Jane Doe"
                    />
                  </div>
                  <div className="grid gap-2">
                    <Label htmlFor="signed-by-title">Title</Label>
                    <Input
                      id="signed-by-title"
                      value={form.signedByTitle}
                      onChange={(e) => setForm({ ...form, signedByTitle: e.target.value })}
                      placeholder="CEO"
                    />
                  </div>
                </div>
              </div>

              <div className="grid gap-2">
                <Label htmlFor="contract-notes">Notes</Label>
                <Textarea
                  id="contract-notes"
                  value={form.notes}
                  onChange={(e) => setForm({ ...form, notes: e.target.value })}
                  placeholder="Internal notes about this contract…"
                  rows={3}
                />
              </div>
            </div>

            <DialogFooter>
              <Button variant="outline" onClick={() => setDialogOpen(false)}>
                Cancel
              </Button>
              <Button
                onClick={() => saveMutation.mutate()}
                disabled={saveMutation.isPending}
                data-testid="button-save-contract"
              >
                {saveMutation.isPending && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
                {editing ? "Save Changes" : "Create Contract"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        {/* Delete confirmation */}
        <Dialog open={!!deleteTarget} onOpenChange={(o) => !o && setDeleteTarget(null)}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Delete contract?</DialogTitle>
              <DialogDescription>
                This will permanently delete <strong>{deleteTarget?.name}</strong> and any uploaded document.
                This cannot be undone.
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
                Delete
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>
    </div>
  );
}
