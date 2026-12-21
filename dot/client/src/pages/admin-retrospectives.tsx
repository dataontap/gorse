import { useState, useMemo, useEffect } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Link, useLocation } from "wouter";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { Separator } from "@/components/ui/separator";
import {
  ArrowLeft,
  Plus,
  BookOpen,
  Lightbulb,
  Search,
  Tag as TagIcon,
  Download,
  FileText,
  Wrench,
  TicketIcon,
  AlertTriangle,
  Filter,
  Trash2,
  Edit,
} from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { MopAgentChat } from "@/components/scoped-agents";

interface Retrospective {
  id: string;
  sourceType: "mop" | "ticket" | "network_alert" | "manual";
  sourceId: string | null;
  sourceLabel: string | null;
  brandId: string | null;
  title: string;
  whatHappened: string;
  rootCause: string | null;
  fix: string | null;
  eli10: string | null;
  eureka: string | null;
  tags: string[] | null;
  occurredAt: string | null;
  authorUserId: string | null;
  createdAt: string;
  updatedAt: string;
}

interface Brand {
  id: string;
  name: string;
}

const SOURCE_LABELS: Record<string, string> = {
  mop: "Maintenance Op",
  ticket: "Support Ticket",
  network_alert: "Network Alert",
  manual: "Manual Entry",
};

const SOURCE_ICONS: Record<string, any> = {
  mop: Wrench,
  ticket: TicketIcon,
  network_alert: AlertTriangle,
  manual: BookOpen,
};

const SOURCE_COLORS: Record<string, string> = {
  mop: "bg-orange-100 text-orange-800 dark:bg-orange-950 dark:text-orange-300",
  ticket: "bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-300",
  network_alert: "bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300",
  manual: "bg-gray-100 text-gray-800 dark:bg-gray-800 dark:text-gray-200",
};

function formatDate(d: string | null): string {
  if (!d) return "—";
  return new Date(d).toLocaleString();
}

export default function AdminRetrospectives() {
  const { toast } = useToast();
  const [sourceFilter, setSourceFilter] = useState<string>("all");
  const [brandFilter, setBrandFilter] = useState<string>("all");
  const [tagFilter, setTagFilter] = useState<string>("");
  const [searchTerm, setSearchTerm] = useState<string>("");
  const [dateFrom, setDateFrom] = useState<string>("");
  const [dateTo, setDateTo] = useState<string>("");
  const [showCreate, setShowCreate] = useState(false);
  const [editing, setEditing] = useState<Retrospective | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<Retrospective | null>(null);
  const [prefill, setPrefill] = useState<Partial<Retrospective> | null>(null);
  const [location] = useLocation();

  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const st = params.get("sourceType");
    if (st && (st === "mop" || st === "ticket" || st === "network_alert" || st === "manual")) {
      const sid = params.get("sourceId");
      const slabel = params.get("sourceLabel");
      const brand = params.get("brandId");
      const title = params.get("title");
      const tagsParam = params.get("tags");
      const tags = tagsParam
        ? tagsParam.split(",").map((t) => t.trim()).filter(Boolean)
        : [];
      setPrefill({
        sourceType: st as any,
        sourceId: sid ?? null,
        sourceLabel: slabel ?? null,
        brandId: brand ?? null,
        title: title ?? "",
        tags: tags.length > 0 ? tags : null,
      });
      setShowCreate(true);
      window.history.replaceState({}, "", "/admin/retrospectives");
    }
  }, [location]);

  const queryParams = useMemo(() => {
    const p = new URLSearchParams();
    if (sourceFilter !== "all") p.set("sourceType", sourceFilter);
    if (brandFilter !== "all") p.set("brandId", brandFilter);
    if (tagFilter.trim()) p.set("tag", tagFilter.trim());
    if (searchTerm.trim()) p.set("search", searchTerm.trim());
    if (dateFrom) p.set("dateFrom", new Date(dateFrom).toISOString());
    if (dateTo) {
      const end = new Date(dateTo);
      end.setHours(23, 59, 59, 999);
      p.set("dateTo", end.toISOString());
    }
    return p.toString();
  }, [sourceFilter, brandFilter, tagFilter, searchTerm, dateFrom, dateTo]);

  const { data, isLoading } = useQuery<{ retrospectives: Retrospective[]; total: number }>({
    queryKey: ["/api/retrospectives", { sourceType: sourceFilter, brandId: brandFilter, tag: tagFilter, search: searchTerm, dateFrom, dateTo }],
    queryFn: async () => {
      const url = `/api/retrospectives${queryParams ? `?${queryParams}` : ""}`;
      const res = await fetch(url, { credentials: "include" });
      if (!res.ok) throw new Error("Failed to fetch retrospectives");
      return res.json();
    },
  });

  const { data: needed } = useQuery<{ items: any[]; total: number }>({
    queryKey: ["/api/retrospectives/needed"],
    queryFn: async () => {
      const res = await fetch("/api/retrospectives/needed?limit=10", { credentials: "include" });
      if (!res.ok) return { items: [], total: 0 };
      return res.json();
    },
    refetchInterval: 60000,
  });

  const { data: brands = [] } = useQuery<Brand[]>({
    queryKey: ["/api/brands"],
    queryFn: async () => {
      const res = await fetch("/api/brands", { credentials: "include" });
      if (!res.ok) return [];
      return res.json();
    },
  });

  const retros = data?.retrospectives ?? [];

  const allTags = useMemo(() => {
    const set = new Set<string>();
    for (const r of retros) (r.tags ?? []).forEach((t) => set.add(t));
    return Array.from(set).sort();
  }, [retros]);

  const counts = useMemo(() => {
    const c = { mop: 0, ticket: 0, network_alert: 0, manual: 0 };
    for (const r of retros) c[r.sourceType] = (c[r.sourceType] ?? 0) + 1;
    return c;
  }, [retros]);

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => {
      await apiRequest("DELETE", `/api/retrospectives/${id}`);
    },
    onSuccess: () => {
      toast({ title: "Retrospective deleted" });
      queryClient.invalidateQueries({ queryKey: ["/api/retrospectives"] });
      setConfirmDelete(null);
    },
    onError: () => {
      toast({ title: "Error", description: "Failed to delete retrospective", variant: "destructive" });
    },
  });

  const exportUrl = (ext: "md" | "csv") => {
    const url = `/api/retrospectives/export.${ext}${queryParams ? `?${queryParams}` : ""}`;
    return url;
  };

  return (
    <div className="min-h-screen bg-background">
      <div className="container mx-auto py-6 px-4 max-w-7xl">
        <div className="flex items-center justify-between gap-3 mb-6 flex-wrap">
          <div>
            <Link href="/admin">
              <Button variant="ghost" size="sm" className="mb-2 -ml-2" data-testid="button-back-to-admin">
                <ArrowLeft className="h-4 w-4 mr-1" /> Back to Admin
              </Button>
            </Link>
            <h1 className="text-3xl font-bold flex items-center gap-2" data-testid="heading-retrospectives">
              <Lightbulb className="h-7 w-7 text-amber-500" />
              Operations Retrospectives & Eureka Log
            </h1>
            <p className="text-muted-foreground mt-1 max-w-3xl">
              Capture lessons from completed maintenance ops, resolved P1/P2 tickets, and acknowledged critical alerts.
              Past retros are automatically surfaced in the Subscriber Network Investigation Panel and injected into the AI Assistant's context.
            </p>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <Button variant="outline" size="sm" asChild data-testid="button-export-md">
              <a href={exportUrl("md")} download>
                <FileText className="h-4 w-4 mr-1" /> Markdown
              </a>
            </Button>
            <Button variant="outline" size="sm" asChild data-testid="button-export-csv">
              <a href={exportUrl("csv")} download>
                <Download className="h-4 w-4 mr-1" /> CSV
              </a>
            </Button>
            <Button onClick={() => setShowCreate(true)} data-testid="button-new-retro">
              <Plus className="h-4 w-4 mr-1" /> New Retrospective
            </Button>
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-6">
          {(["mop", "ticket", "network_alert", "manual"] as const).map((src) => {
            const Icon = SOURCE_ICONS[src];
            return (
              <Card key={src} data-testid={`card-count-${src}`}>
                <CardContent className="pt-4">
                  <div className="flex items-center gap-2">
                    <Icon className="h-4 w-4 text-muted-foreground" />
                    <span className="text-xs text-muted-foreground">{SOURCE_LABELS[src]}</span>
                  </div>
                  <div className="text-2xl font-bold mt-1">{counts[src] ?? 0}</div>
                </CardContent>
              </Card>
            );
          })}
        </div>

        {needed && needed.items.length > 0 && (
          <Card className="mb-6 border-amber-300 dark:border-amber-800 bg-amber-50/50 dark:bg-amber-950/20" data-testid="card-needed-retros">
            <CardHeader className="pb-2">
              <CardTitle className="text-sm flex items-center gap-2">
                <Lightbulb className="h-4 w-4 text-amber-500" />
                {needed.total} item{needed.total === 1 ? "" : "s"} need a retrospective
              </CardTitle>
              <CardDescription className="text-xs">
                Recently resolved P1/P2 tickets and acknowledged critical/high alerts without a captured lesson yet.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-1.5">
              {needed.items.slice(0, 5).map((it: any) => (
                <div key={`${it.sourceType}-${it.sourceId}`} className="flex items-center justify-between gap-2 text-sm">
                  <div className="min-w-0 flex items-center gap-2 flex-wrap">
                    <Badge variant="outline" className="text-[10px]">{it.sourceType === "ticket" ? "Ticket" : "Alert"}</Badge>
                    <Badge variant="outline" className="font-mono text-[10px]">{it.sourceLabel}</Badge>
                    <span className="truncate">{it.title}</span>
                    {it.priority && <Badge variant="secondary" className="text-[10px]">{it.priority}</Badge>}
                    {it.severity && <Badge variant="secondary" className="text-[10px]">{it.severity}</Badge>}
                  </div>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-7 text-xs shrink-0"
                    onClick={() => {
                      setPrefill({
                        sourceType: it.sourceType,
                        sourceId: it.sourceId,
                        sourceLabel: it.sourceLabel,
                        title: it.title,
                        tags: it.tags ?? [],
                      } as any);
                      setShowCreate(true);
                    }}
                    data-testid={`button-capture-${it.sourceType}-${it.sourceId}`}
                  >
                    Capture
                  </Button>
                </div>
              ))}
            </CardContent>
          </Card>
        )}

        <Card className="mb-6">
          <CardHeader className="pb-3">
            <CardTitle className="text-sm flex items-center gap-2">
              <Filter className="h-4 w-4" /> Filters
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <div>
                <Label className="text-xs">Source Type</Label>
                <Select value={sourceFilter} onValueChange={setSourceFilter}>
                  <SelectTrigger data-testid="filter-source"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All sources</SelectItem>
                    <SelectItem value="mop">Maintenance Op</SelectItem>
                    <SelectItem value="ticket">Support Ticket</SelectItem>
                    <SelectItem value="network_alert">Network Alert</SelectItem>
                    <SelectItem value="manual">Manual Entry</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label className="text-xs">Brand</Label>
                <Select value={brandFilter} onValueChange={setBrandFilter}>
                  <SelectTrigger data-testid="filter-brand"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All brands</SelectItem>
                    {brands.map((b) => (
                      <SelectItem key={b.id} value={b.id}>{b.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label className="text-xs">Tag</Label>
                <Input
                  placeholder="e.g. roaming, sbc"
                  value={tagFilter}
                  onChange={(e) => setTagFilter(e.target.value)}
                  data-testid="filter-tag"
                />
                {allTags.length > 0 && (
                  <div className="flex gap-1 flex-wrap mt-1">
                    {allTags.slice(0, 8).map((t) => (
                      <button
                        key={t}
                        onClick={() => setTagFilter(t)}
                        className="text-[10px] text-muted-foreground hover:text-foreground underline"
                        data-testid={`tag-suggestion-${t}`}
                      >
                        {t}
                      </button>
                    ))}
                  </div>
                )}
              </div>
              <div>
                <Label className="text-xs">Search</Label>
                <div className="relative">
                  <Search className="absolute left-2 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
                  <Input
                    className="pl-7"
                    placeholder="Search title, root cause, eureka..."
                    value={searchTerm}
                    onChange={(e) => setSearchTerm(e.target.value)}
                    data-testid="filter-search"
                  />
                </div>
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mt-3">
              <div>
                <Label className="text-xs">From date</Label>
                <Input
                  type="date"
                  value={dateFrom}
                  onChange={(e) => setDateFrom(e.target.value)}
                  data-testid="filter-date-from"
                />
              </div>
              <div>
                <Label className="text-xs">To date</Label>
                <Input
                  type="date"
                  value={dateTo}
                  onChange={(e) => setDateTo(e.target.value)}
                  data-testid="filter-date-to"
                />
              </div>
              {(dateFrom || dateTo || tagFilter || searchTerm || sourceFilter !== "all" || brandFilter !== "all") && (
                <div className="flex items-end">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setSourceFilter("all");
                      setBrandFilter("all");
                      setTagFilter("");
                      setSearchTerm("");
                      setDateFrom("");
                      setDateTo("");
                    }}
                    data-testid="button-clear-filters"
                  >
                    Clear all filters
                  </Button>
                </div>
              )}
            </div>
          </CardContent>
        </Card>

        {isLoading ? (
          <div className="space-y-3">
            {[1, 2, 3].map((i) => (
              <Skeleton key={i} className="h-32 w-full" />
            ))}
          </div>
        ) : retros.length === 0 ? (
          <Card>
            <CardContent className="py-16 text-center text-muted-foreground">
              <BookOpen className="h-10 w-10 mx-auto mb-3 opacity-30" />
              <p className="font-medium">No retrospectives yet</p>
              <p className="text-sm mt-1">
                Capture your first lesson — from a finished MOP, a resolved ticket, an acknowledged alert, or as a standalone entry.
              </p>
              <Button className="mt-4" onClick={() => setShowCreate(true)}>
                <Plus className="h-4 w-4 mr-1" /> Add Retrospective
              </Button>
            </CardContent>
          </Card>
        ) : (
          <div className="space-y-3">
            {retros.map((r) => (
              <RetroCard
                key={r.id}
                retro={r}
                brandName={brands.find((b) => b.id === r.brandId)?.name}
                onEdit={() => setEditing(r)}
                onDelete={() => setConfirmDelete(r)}
              />
            ))}
          </div>
        )}

        {showCreate && (
          <RetroFormDialog
            open={showCreate}
            onOpenChange={(o) => { setShowCreate(o); if (!o) setPrefill(null); }}
            brands={brands}
            mode="create"
            initial={prefill as any}
          />
        )}
        {editing && (
          <RetroFormDialog
            open={!!editing}
            onOpenChange={(o) => { if (!o) setEditing(null); }}
            brands={brands}
            mode="edit"
            initial={editing}
          />
        )}

        {confirmDelete && (
          <Dialog open={!!confirmDelete} onOpenChange={(o) => { if (!o) setConfirmDelete(null); }}>
            <DialogContent className="max-w-md">
              <DialogHeader>
                <DialogTitle>Delete Retrospective</DialogTitle>
                <DialogDescription>
                  Permanently remove "{confirmDelete.title}"? This cannot be undone.
                </DialogDescription>
              </DialogHeader>
              <DialogFooter>
                <Button variant="outline" onClick={() => setConfirmDelete(null)}>Cancel</Button>
                <Button
                  variant="destructive"
                  onClick={() => deleteMutation.mutate(confirmDelete.id)}
                  disabled={deleteMutation.isPending}
                  data-testid="button-confirm-delete"
                >
                  {deleteMutation.isPending ? "Deleting..." : "Delete"}
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        )}
      </div>
    </div>
  );
}

function RetroCard({
  retro,
  brandName,
  onEdit,
  onDelete,
}: {
  retro: Retrospective;
  brandName: string | undefined;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const Icon = SOURCE_ICONS[retro.sourceType] || BookOpen;
  return (
    <Card data-testid={`retro-card-${retro.id}`}>
      <CardContent className="pt-4">
        <div className="flex items-start justify-between gap-3 flex-wrap">
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <Badge className={SOURCE_COLORS[retro.sourceType]}>
                <Icon className="h-3 w-3 mr-1" />
                {SOURCE_LABELS[retro.sourceType]}
              </Badge>
              {retro.sourceLabel && (
                <Badge variant="outline" className="font-mono text-xs" data-testid={`badge-source-${retro.id}`}>
                  {retro.sourceLabel}
                </Badge>
              )}
              {brandName && (
                <Badge variant="outline" className="text-xs">{brandName}</Badge>
              )}
              {retro.occurredAt && (
                <span className="text-xs text-muted-foreground">Occurred {formatDate(retro.occurredAt)}</span>
              )}
            </div>
            <h3 className="text-lg font-semibold mt-2" data-testid={`retro-title-${retro.id}`}>{retro.title}</h3>
          </div>
          <div className="flex items-center gap-1">
            <Button variant="ghost" size="sm" onClick={onEdit} data-testid={`button-edit-${retro.id}`}>
              <Edit className="h-4 w-4" />
            </Button>
            <Button variant="ghost" size="sm" onClick={onDelete} data-testid={`button-delete-${retro.id}`}>
              <Trash2 className="h-4 w-4 text-red-500" />
            </Button>
          </div>
        </div>

        {retro.eureka && (
          <div className="mt-3 bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 rounded-lg p-3 flex gap-2">
            <Lightbulb className="h-4 w-4 text-amber-500 shrink-0 mt-0.5" />
            <p className="text-sm font-medium text-amber-900 dark:text-amber-200">{retro.eureka}</p>
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 mt-3 text-sm">
          <div>
            <Label className="text-xs text-muted-foreground">What happened</Label>
            <p className="whitespace-pre-wrap mt-0.5">{retro.whatHappened}</p>
          </div>
          {retro.rootCause && (
            <div>
              <Label className="text-xs text-muted-foreground">Root cause</Label>
              <p className="whitespace-pre-wrap mt-0.5">{retro.rootCause}</p>
            </div>
          )}
          {retro.fix && (
            <div>
              <Label className="text-xs text-muted-foreground">Fix</Label>
              <p className="whitespace-pre-wrap mt-0.5">{retro.fix}</p>
            </div>
          )}
          {retro.eli10 && (
            <div>
              <Label className="text-xs text-muted-foreground">ELI10 (Explain Like I'm 10)</Label>
              <p className="whitespace-pre-wrap mt-0.5 italic text-muted-foreground">{retro.eli10}</p>
            </div>
          )}
        </div>

        {retro.tags && retro.tags.length > 0 && (
          <div className="flex items-center gap-1.5 flex-wrap mt-3 pt-3 border-t">
            <TagIcon className="h-3 w-3 text-muted-foreground" />
            {retro.tags.map((t) => (
              <Badge key={t} variant="secondary" className="text-[10px]" data-testid={`tag-${t}`}>{t}</Badge>
            ))}
          </div>
        )}

        <div className="text-[10px] text-muted-foreground mt-2">
          Logged {formatDate(retro.createdAt)}
        </div>
      </CardContent>
    </Card>
  );
}

function RetroFormDialog({
  open,
  onOpenChange,
  brands,
  mode,
  initial,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  brands: Brand[];
  mode: "create" | "edit";
  initial?: Retrospective;
}) {
  const { toast } = useToast();
  const [form, setForm] = useState({
    sourceType: initial?.sourceType ?? "manual",
    sourceId: initial?.sourceId ?? "",
    sourceLabel: initial?.sourceLabel ?? "",
    brandId: initial?.brandId ?? "",
    title: initial?.title ?? "",
    whatHappened: initial?.whatHappened ?? "",
    rootCause: initial?.rootCause ?? "",
    fix: initial?.fix ?? "",
    eli10: initial?.eli10 ?? "",
    eureka: initial?.eureka ?? "",
    tagsInput: (initial?.tags ?? []).join(", "),
    occurredAt: initial?.occurredAt ? initial.occurredAt.slice(0, 16) : "",
  });

  const saveMutation = useMutation({
    mutationFn: async () => {
      const tags = form.tagsInput
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean);
      const body: any = {
        sourceType: form.sourceType,
        sourceId: form.sourceId || null,
        sourceLabel: form.sourceLabel || null,
        brandId: form.brandId || null,
        title: form.title,
        whatHappened: form.whatHappened,
        rootCause: form.rootCause || null,
        fix: form.fix || null,
        eli10: form.eli10 || null,
        eureka: form.eureka || null,
        tags,
        occurredAt: form.occurredAt ? new Date(form.occurredAt).toISOString() : null,
      };
      if (mode === "create") {
        const res = await apiRequest("POST", "/api/retrospectives", body);
        return res.json();
      } else {
        const res = await apiRequest("PATCH", `/api/retrospectives/${initial!.id}`, body);
        return res.json();
      }
    },
    onSuccess: () => {
      toast({ title: mode === "create" ? "Retrospective created" : "Retrospective updated" });
      queryClient.invalidateQueries({ queryKey: ["/api/retrospectives"] });
      onOpenChange(false);
    },
    onError: (err: any) => {
      toast({ title: "Error", description: err?.message || "Failed to save", variant: "destructive" });
    },
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Lightbulb className="h-5 w-5 text-amber-500" />
            {mode === "create" ? "New Retrospective" : "Edit Retrospective"}
          </DialogTitle>
          <DialogDescription>
            Capture what happened, why, how it was fixed, and the one-line takeaway.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <Label>Source Type *</Label>
              <Select value={form.sourceType} onValueChange={(v: any) => setForm({ ...form, sourceType: v })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="mop">Maintenance Op</SelectItem>
                  <SelectItem value="ticket">Support Ticket</SelectItem>
                  <SelectItem value="network_alert">Network Alert</SelectItem>
                  <SelectItem value="manual">Manual Entry</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>Source Reference (optional)</Label>
              <Input
                placeholder="e.g. MOP-00042, TKT-00123"
                value={form.sourceLabel}
                onChange={(e) => setForm({ ...form, sourceLabel: e.target.value })}
                data-testid="input-source-label"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <Label>Source ID (optional)</Label>
              <Input
                placeholder="DB id of the source record"
                value={form.sourceId}
                onChange={(e) => setForm({ ...form, sourceId: e.target.value })}
              />
            </div>
            <div>
              <Label>Brand (optional)</Label>
              <Select value={form.brandId || "none"} onValueChange={(v) => setForm({ ...form, brandId: v === "none" ? "" : v })}>
                <SelectTrigger><SelectValue placeholder="No brand" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">No brand</SelectItem>
                  {brands.map((b) => (
                    <SelectItem key={b.id} value={b.id}>{b.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          <div>
            <Label>Title *</Label>
            <Input
              placeholder="Short headline (e.g. 'TLS rollover broke Dot USA peering for 12 min')"
              value={form.title}
              onChange={(e) => setForm({ ...form, title: e.target.value })}
              data-testid="input-title"
            />
          </div>

          <div>
            <Label>What happened *</Label>
            <Textarea
              rows={3}
              placeholder="Timeline / observed behavior"
              value={form.whatHappened}
              onChange={(e) => setForm({ ...form, whatHappened: e.target.value })}
              data-testid="input-what-happened"
            />
          </div>

          <div>
            <Label>Root cause</Label>
            <Textarea
              rows={2}
              placeholder="Underlying cause"
              value={form.rootCause}
              onChange={(e) => setForm({ ...form, rootCause: e.target.value })}
              data-testid="input-root-cause"
            />
          </div>

          <div>
            <Label>Fix</Label>
            <Textarea
              rows={2}
              placeholder="What resolved it"
              value={form.fix}
              onChange={(e) => setForm({ ...form, fix: e.target.value })}
              data-testid="input-fix"
            />
          </div>

          <div>
            <Label>ELI10 — Explain Like I'm 10</Label>
            <Textarea
              rows={2}
              placeholder="Plain-language explanation"
              value={form.eli10}
              onChange={(e) => setForm({ ...form, eli10: e.target.value })}
              data-testid="input-eli10"
            />
          </div>

          <div>
            <Label className="flex items-center gap-1">
              <Lightbulb className="h-3.5 w-3.5 text-amber-500" />
              Eureka — one-line takeaway
            </Label>
            <Input
              placeholder="The 'aha' lesson in one sentence"
              value={form.eureka}
              onChange={(e) => setForm({ ...form, eureka: e.target.value })}
              data-testid="input-eureka"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <Label>Tags (comma-separated)</Label>
              <Input
                placeholder="roaming, sbc, tls"
                value={form.tagsInput}
                onChange={(e) => setForm({ ...form, tagsInput: e.target.value })}
                data-testid="input-tags"
              />
            </div>
            <div>
              <Label>Occurred At</Label>
              <Input
                type="datetime-local"
                value={form.occurredAt}
                onChange={(e) => setForm({ ...form, occurredAt: e.target.value })}
              />
            </div>
          </div>
        </div>

        <Separator />

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button
            onClick={() => saveMutation.mutate()}
            disabled={
              saveMutation.isPending ||
              !form.title.trim() ||
              form.title.trim().length < 3 ||
              !form.whatHappened.trim() ||
              form.whatHappened.trim().length < 5
            }
            data-testid="button-save-retro"
          >
            {saveMutation.isPending ? "Saving..." : mode === "create" ? "Create" : "Save"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
