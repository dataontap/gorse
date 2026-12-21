import { useState, useEffect, useMemo } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Link, useLocation } from "wouter";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { Plus, FileText, Trash2, ArrowLeft, Search, X } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { TENDER_STATUSES, type Tender } from "@shared/schema";
import {
  RFI_RFQ_CATEGORIES,
  getCategory,
  type TenderCategoryCoverage,
} from "@shared/rfi-rfq-categories";

type TenderWithCoverage = Tender & { coverage?: TenderCategoryCoverage };

const STATUS_COLOR: Record<string, string> = {
  draft: "bg-slate-100 text-slate-800",
  in_review: "bg-amber-100 text-amber-900",
  approved: "bg-emerald-100 text-emerald-900",
  rejected: "bg-red-100 text-red-900",
  submitted: "bg-blue-100 text-blue-900",
};
const STATUS_LABEL: Record<string, string> = {
  draft: "Draft",
  in_review: "In review",
  approved: "Approved",
  rejected: "Rejected",
  submitted: "Submitted",
};

function CoverageDonut({ covered, total }: { covered: number; total: number }) {
  const pct = total > 0 ? covered / total : 0;
  const r = 14;
  const c = 2 * Math.PI * r;
  const offset = c * (1 - pct);
  return (
    <svg width="36" height="36" viewBox="0 0 36 36" className="shrink-0" aria-hidden="true">
      <circle cx="18" cy="18" r={r} fill="none" stroke="currentColor" strokeWidth="4" className="text-muted opacity-30" />
      <circle
        cx="18" cy="18" r={r} fill="none" stroke="currentColor" strokeWidth="4"
        className="text-emerald-500"
        strokeDasharray={c}
        strokeDashoffset={offset}
        transform="rotate(-90 18 18)"
        strokeLinecap="round"
      />
    </svg>
  );
}

export default function AdminRfiRfq() {
  const [location, navigate] = useLocation();
  const { toast } = useToast();
  // Initialise filters from the URL query string so that returning from
  // a tender workspace (via the back link) restores the exact list state
  // the user came from.
  const initialFromUrl = useMemo(() => {
    if (typeof window === "undefined") return { search: "", status: "all", category: null as string | null };
    const sp = new URLSearchParams(window.location.search);
    return {
      search: sp.get("search") || "",
      status: sp.get("status") || "all",
      category: sp.get("category"),
    };
  }, [location]);
  const [search, setSearch] = useState(initialFromUrl.search);
  const [statusFilter, setStatusFilter] = useState<string>(initialFromUrl.status);
  const [categoryFilter, setCategoryFilter] = useState<string | null>(initialFromUrl.category);
  const [createOpen, setCreateOpen] = useState(false);
  const [form, setForm] = useState({ title: "", customer: "", description: "", dueDate: "" });

  const params = new URLSearchParams();
  if (search) params.set("search", search);
  if (statusFilter !== "all") params.set("status", statusFilter);
  if (categoryFilter) params.set("category", categoryFilter);
  const qs = params.toString();

  // Mirror filter state into the URL (replaceState so we don't pollute the
  // back-button history with every keystroke). Workspace back-link reads
  // this on return to restore filters.
  useEffect(() => {
    if (typeof window === "undefined") return;
    const target = `/admin/rfi-rfq${qs ? `?${qs}` : ""}`;
    const current = window.location.pathname + window.location.search;
    if (target !== current) {
      window.history.replaceState(window.history.state, "", target);
    }
  }, [qs]);

  // Encoded return-to-list state appended to every workspace navigation so
  // the workspace's back link can rebuild the same filtered list.
  const fromParam = qs ? `&from=${encodeURIComponent(qs)}` : "";

  const { data, isLoading } = useQuery<{ tenders: TenderWithCoverage[] }>({
    queryKey: ["/api/tenders", qs],
    queryFn: async () => {
      const res = await fetch(`/api/tenders${qs ? `?${qs}` : ""}`, { credentials: "include" });
      if (!res.ok) throw new Error(await res.text());
      return res.json();
    },
  });

  const createMutation = useMutation({
    mutationFn: async () => {
      const body = {
        title: form.title,
        customer: form.customer,
        description: form.description || undefined,
        dueDate: form.dueDate ? new Date(form.dueDate).toISOString() : undefined,
      };
      const res = await apiRequest("POST", "/api/tenders", body);
      return res.json();
    },
    onSuccess: (t: Tender) => {
      queryClient.invalidateQueries({ queryKey: ["/api/tenders"] });
      setCreateOpen(false);
      setForm({ title: "", customer: "", description: "", dueDate: "" });
      toast({ title: "Tender created" });
      navigate(`/admin/rfi-rfq/${t.id}`);
    },
    onError: (err: any) => toast({ title: "Failed", description: err?.message || "Could not create", variant: "destructive" }),
  });

  const deleteMutation = useMutation({
    mutationFn: async (id: string) => {
      await apiRequest("DELETE", `/api/tenders/${id}`);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/tenders"] });
      toast({ title: "Deleted" });
    },
    onError: (err: any) => toast({ title: "Delete failed", description: err?.message, variant: "destructive" }),
  });

  return (
    <TooltipProvider>
    <div className="container mx-auto py-6 px-4 max-w-7xl">
      <div className="mb-4">
        <Link href="/admin"><Button variant="ghost" size="sm" data-testid="link-back-admin"><ArrowLeft className="h-4 w-4 mr-2" />Admin</Button></Link>
      </div>
      <div className="flex items-center justify-between mb-6">
        <div>
          <h1 className="text-2xl font-bold flex items-center gap-2"><FileText className="h-6 w-6" /> RFI / RFQ Workspace</h1>
          <p className="text-sm text-muted-foreground">Manage tender intakes, AI-assisted answers and approvals.</p>
        </div>
        <Button onClick={() => setCreateOpen(true)} data-testid="button-new-tender"><Plus className="h-4 w-4 mr-2" />New tender</Button>
      </div>

      <Card className="mb-4">
        <CardContent className="pt-6 flex flex-wrap gap-3 items-end">
          <div className="flex-1 min-w-[220px]">
            <Label htmlFor="search">Search</Label>
            <div className="relative">
              <Search className="absolute left-2 top-2.5 h-4 w-4 text-muted-foreground" />
              <Input id="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Title or customer…" className="pl-8" data-testid="input-search" />
            </div>
          </div>
          <div className="w-48">
            <Label>Status</Label>
            <Select value={statusFilter} onValueChange={setStatusFilter}>
              <SelectTrigger data-testid="select-status"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All</SelectItem>
                {TENDER_STATUSES.map((s) => <SelectItem key={s} value={s}>{STATUS_LABEL[s]}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
        </CardContent>
      </Card>

      <div className="mb-4">
        <div className="text-xs uppercase tracking-wide text-muted-foreground mb-2">Filter by category</div>
        <div className="flex flex-wrap gap-2" data-testid="category-filter-chips">
          <Badge
            variant={categoryFilter === null ? "default" : "outline"}
            className="cursor-pointer"
            onClick={() => setCategoryFilter(null)}
            data-testid="chip-category-all"
          >
            All
          </Badge>
          {RFI_RFQ_CATEGORIES.map((c) => (
            <Badge
              key={c.slug}
              variant={categoryFilter === c.slug ? "default" : "outline"}
              className="cursor-pointer"
              onClick={() => setCategoryFilter(categoryFilter === c.slug ? null : c.slug)}
              title={c.description}
              data-testid={`chip-category-${c.slug}`}
            >
              {c.label}
              {categoryFilter === c.slug && <X className="h-3 w-3 ml-1" />}
            </Badge>
          ))}
        </div>
      </div>

      {!isLoading && data?.tenders && data.tenders.length > 0 && (() => {
        const tenders = data.tenders;
        const totalTenders = tenders.length;
        const counts = new Map<string, number>();
        for (const t of tenders) {
          const present = t.coverage?.present || [];
          const seen = new Set<string>();
          for (const p of present) {
            if (!p.canonical) continue;
            if (seen.has(p.slug)) continue;
            seen.add(p.slug);
            counts.set(p.slug, (counts.get(p.slug) || 0) + 1);
          }
        }
        const rows = RFI_RFQ_CATEGORIES.map((c) => ({
          slug: c.slug,
          label: c.label,
          description: c.description,
          covered: counts.get(c.slug) || 0,
        })).sort((a, b) => a.covered - b.covered || a.label.localeCompare(b.label));
        const weakest = rows.filter((r) => r.covered < totalTenders).slice(0, 3);
        return (
          <Card className="mb-4" data-testid="portfolio-coverage">
            <CardHeader className="pb-2">
              <CardTitle className="text-base">Portfolio coverage</CardTitle>
              <CardDescription>
                How often each canonical category appears across the {totalTenders} visible tender{totalTenders === 1 ? "" : "s"}.
                {weakest.length > 0 && (
                  <> Weakest: <strong>{weakest.map((w) => `${w.label} (${w.covered}/${totalTenders})`).join(", ")}</strong>.</>
                )}
              </CardDescription>
            </CardHeader>
            <CardContent>
              <div className="grid gap-1.5 sm:grid-cols-2">
                {rows.map((r) => {
                  const pct = totalTenders > 0 ? (r.covered / totalTenders) * 100 : 0;
                  const weak = r.covered === 0
                    ? "bg-red-500"
                    : r.covered < totalTenders / 2
                      ? "bg-amber-500"
                      : "bg-emerald-500";
                  const active = categoryFilter === r.slug;
                  return (
                    <button
                      key={r.slug}
                      type="button"
                      onClick={() => setCategoryFilter(active ? null : r.slug)}
                      title={r.description}
                      className={`text-left rounded px-2 py-1.5 hover:bg-accent transition ${active ? "bg-accent ring-1 ring-primary" : ""}`}
                      data-testid={`portfolio-bar-${r.slug}`}
                    >
                      <div className="flex items-center justify-between text-xs mb-1">
                        <span className="truncate">{r.label}</span>
                        <span className="font-medium tabular-nums whitespace-nowrap ml-2">{r.covered}/{totalTenders}</span>
                      </div>
                      <div className="h-1.5 w-full bg-muted rounded overflow-hidden">
                        <div className={`h-full ${weak}`} style={{ width: `${pct}%` }} />
                      </div>
                    </button>
                  );
                })}
              </div>
            </CardContent>
          </Card>
        );
      })()}

      {isLoading ? (
        <div className="space-y-2">{Array.from({ length: 3 }).map((_, i) => <Skeleton key={i} className="h-28 w-full" />)}</div>
      ) : !data?.tenders?.length ? (
        <Card><CardContent className="py-12 text-center text-muted-foreground">
          {categoryFilter
            ? <>No tenders contain the <strong>{getCategory(categoryFilter)?.label || categoryFilter}</strong> category. <button className="underline" onClick={() => setCategoryFilter(null)}>Clear filter</button>.</>
            : <>No tenders yet. Click <strong>New tender</strong> to start.</>}
        </CardContent></Card>
      ) : (
        <div className="space-y-2">
          {data.tenders.map((t) => {
            const cov = t.coverage;
            return (
              <Card key={t.id} className="hover:shadow transition" data-testid={`tender-row-${t.id}`}>
                <CardContent className="py-4 flex flex-col gap-3">
                  <div className="flex items-center justify-between gap-3">
                    <Link href={`/admin/rfi-rfq/${t.id}${fromParam ? `?${fromParam.slice(1)}` : ""}`} className="flex-1 min-w-0">
                      <div className="font-medium truncate">{t.title}</div>
                      <div className="text-sm text-muted-foreground truncate">{t.customer} {t.dueDate ? `· due ${new Date(t.dueDate).toLocaleDateString()}` : ""}</div>
                    </Link>
                    {cov && (
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <div className="flex items-center gap-2 text-xs" data-testid={`coverage-${t.id}`}>
                            <CoverageDonut covered={cov.canonicalCovered} total={cov.canonicalTotal} />
                            <span className="font-medium whitespace-nowrap">{cov.canonicalCovered} / {cov.canonicalTotal} categories</span>
                          </div>
                        </TooltipTrigger>
                        <TooltipContent className="max-w-xs">
                          {cov.missing.length === 0 ? (
                            <div>All canonical categories covered.</div>
                          ) : (
                            <div>
                              <div className="font-semibold mb-1">Missing:</div>
                              <div className="text-xs">{cov.missing.map((m) => m.label).join(", ")}</div>
                            </div>
                          )}
                        </TooltipContent>
                      </Tooltip>
                    )}
                    <Badge className={STATUS_COLOR[t.status] || ""}>{STATUS_LABEL[t.status] || t.status}</Badge>
                    <Button variant="ghost" size="icon" onClick={() => { if (confirm("Delete this tender?")) deleteMutation.mutate(t.id); }} data-testid={`button-delete-${t.id}`}>
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                  {cov && cov.present.length > 0 && (
                    <div className="flex flex-wrap gap-1.5" data-testid={`tags-${t.id}`}>
                      {cov.present.map((p) => (
                        <Link key={p.slug} href={`/admin/rfi-rfq/${t.id}?category=${encodeURIComponent(p.slug)}${fromParam}`}>
                          <Badge
                            variant={p.canonical ? "secondary" : "outline"}
                            className={`cursor-pointer text-xs ${p.canonical ? "" : "border-dashed"}`}
                            title={p.canonical ? "Canonical category" : "Custom / fused — inferred from source"}
                            data-testid={`tag-${t.id}-${p.slug}`}
                          >
                            {p.label} <span className="opacity-60 ml-1">({p.count})</span>
                          </Badge>
                        </Link>
                      ))}
                    </div>
                  )}
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent>
          <DialogHeader><DialogTitle>New tender</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <div>
              <Label>Title *</Label>
              <Input value={form.title} onChange={(e) => setForm((f) => ({ ...f, title: e.target.value }))} data-testid="input-title" />
            </div>
            <div>
              <Label>Customer *</Label>
              <Input value={form.customer} onChange={(e) => setForm((f) => ({ ...f, customer: e.target.value }))} data-testid="input-customer" />
            </div>
            <div>
              <Label>Due date</Label>
              <Input type="date" value={form.dueDate} onChange={(e) => setForm((f) => ({ ...f, dueDate: e.target.value }))} />
            </div>
            <div>
              <Label>Description</Label>
              <Textarea value={form.description} onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))} rows={3} />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCreateOpen(false)}>Cancel</Button>
            <Button onClick={() => createMutation.mutate()} disabled={createMutation.isPending || !form.title || !form.customer} data-testid="button-submit-create">
              {createMutation.isPending ? "Creating…" : "Create"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
    </TooltipProvider>
  );
}
