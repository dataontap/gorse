// Task #547: Admin console for the consented Data & Value Exchange program.
// Two halves: (1) offers catalog CRUD — title/description/category, optional
// brand scope, optional required consent category, optional plan eligibility;
// (2) brand-scoped analytics — consent grant rates per category and offer
// engagement (interested/accepted/dismissed). Payments are out of scope.
import { useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Link } from "wouter";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { Progress } from "@/components/ui/progress";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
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
import { ArrowLeft, Plus, Edit, Trash2, Handshake, BarChart3, Gift, Loader2 } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { CONSENT_CATEGORIES, OFFER_CATEGORIES } from "@shared/consent-categories";

interface Brand {
  id: string;
  name: string;
}
interface Plan {
  id: string;
  name: string;
}
interface Offer {
  id: string;
  brandId: string | null;
  brandName?: string | null;
  title: string;
  description: string;
  category: string;
  requiredConsentCategory: string | null;
  eligiblePlanIds: string[];
  status: string;
  createdAt: string | null;
}
interface Analytics {
  totalSubscribers: number;
  categories: { category: string; granted: number; revoked: number; rate: number }[];
  offers: {
    offerId: string;
    title: string;
    status: string;
    brandName: string | null;
    interested: number;
    accepted: number;
    dismissed: number;
  }[];
}

const CATEGORY_LABELS: Record<string, string> = {
  insurance: "Insurance",
  fintech: "Fintech",
  perk: "Perk",
  plan_addon: "Plan add-on",
  other: "Other",
};

const CONSENT_TITLES: Record<string, string> = Object.fromEntries(
  CONSENT_CATEGORIES.map((c) => [c.id, c.title])
);

interface OfferForm {
  brandId: string;
  title: string;
  description: string;
  category: string;
  requiredConsentCategory: string;
  eligiblePlanIds: string[];
  status: string;
}

const EMPTY_FORM: OfferForm = {
  brandId: "",
  title: "",
  description: "",
  category: "perk",
  requiredConsentCategory: "",
  eligiblePlanIds: [],
  status: "active",
};

export default function AdminValueExchange() {
  const { toast } = useToast();
  const [brandFilter, setBrandFilter] = useState<string>("");
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<Offer | null>(null);
  const [form, setForm] = useState<OfferForm>(EMPTY_FORM);

  const brandsQ = useQuery<Brand[]>({ queryKey: ["/api/admin/brands"] });
  const plansQ = useQuery<Plan[]>({ queryKey: ["/api/plans"] });
  const offersQ = useQuery<{ offers: Offer[] }>({
    queryKey: ["/api/consent/admin/offers", brandFilter],
    queryFn: async () => {
      const res = await fetch(
        `/api/consent/admin/offers${brandFilter ? `?brandId=${encodeURIComponent(brandFilter)}` : ""}`,
        { credentials: "include" }
      );
      if (!res.ok) throw new Error("Failed to load offers");
      return res.json();
    },
  });
  const analyticsQ = useQuery<Analytics>({
    queryKey: ["/api/consent/admin/analytics", brandFilter],
    queryFn: async () => {
      const res = await fetch(
        `/api/consent/admin/analytics${brandFilter ? `?brandId=${encodeURIComponent(brandFilter)}` : ""}`,
        { credentials: "include" }
      );
      if (!res.ok) throw new Error("Failed to load analytics");
      return res.json();
    },
  });

  const invalidate = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["/api/consent/admin/offers"] }),
      queryClient.invalidateQueries({ queryKey: ["/api/consent/admin/analytics"] }),
    ]);
  };

  const buildPayload = () => ({
    brandId: form.brandId || null,
    title: form.title.trim(),
    description: form.description.trim(),
    category: form.category,
    requiredConsentCategory: form.requiredConsentCategory || null,
    eligiblePlanIds: form.eligiblePlanIds,
    status: form.status,
  });

  const save = useMutation({
    mutationFn: async () =>
      editing
        ? apiRequest("PUT", `/api/consent/admin/offers/${editing.id}`, buildPayload())
        : apiRequest("POST", "/api/consent/admin/offers", buildPayload()),
    onSuccess: async () => {
      setDialogOpen(false);
      setEditing(null);
      setForm(EMPTY_FORM);
      await invalidate();
      toast({ title: editing ? "Offer updated" : "Offer created" });
    },
    onError: (e: any) => toast({ title: "Save failed", description: String(e?.message ?? e), variant: "destructive" }),
  });

  const remove = useMutation({
    mutationFn: async (id: string) => apiRequest("DELETE", `/api/consent/admin/offers/${id}`),
    onSuccess: async () => {
      await invalidate();
      toast({ title: "Offer deleted" });
    },
    onError: () => toast({ title: "Delete failed", variant: "destructive" }),
  });

  const openCreate = () => {
    setEditing(null);
    setForm(EMPTY_FORM);
    setDialogOpen(true);
  };
  const openEdit = (o: Offer) => {
    setEditing(o);
    setForm({
      brandId: o.brandId ?? "",
      title: o.title,
      description: o.description,
      category: o.category,
      requiredConsentCategory: o.requiredConsentCategory ?? "",
      eligiblePlanIds: o.eligiblePlanIds,
      status: o.status,
    });
    setDialogOpen(true);
  };

  const offers = offersQ.data?.offers ?? [];
  const analytics = analyticsQ.data;
  const plans = plansQ.data ?? [];

  return (
    <div className="min-h-screen bg-background">
      <div className="max-w-6xl mx-auto p-4 md:p-8 space-y-6">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-3">
            <Link href="/admin">
              <Button variant="ghost" size="icon" data-testid="button-back-admin">
                <ArrowLeft className="h-4 w-4" />
              </Button>
            </Link>
            <div>
              <h1 className="text-2xl font-bold tracking-tight flex items-center gap-2" data-testid="heading-value-exchange">
                <Handshake className="h-6 w-6 text-muted-foreground" />
                Data & Value Exchange
              </h1>
              <p className="text-muted-foreground text-sm">
                Consent-gated offers catalog and opt-in analytics. Nothing is shared without the subscriber's explicit consent.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <Select value={brandFilter || "all"} onValueChange={(v) => setBrandFilter(v === "all" ? "" : v)}>
              <SelectTrigger className="w-[200px]" data-testid="select-brand-filter">
                <SelectValue placeholder="All brands" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All brands</SelectItem>
                {(brandsQ.data ?? []).map((b) => (
                  <SelectItem key={b.id} value={b.id}>{b.name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button onClick={openCreate} data-testid="button-new-offer">
              <Plus className="h-4 w-4 mr-1.5" />
              New offer
            </Button>
          </div>
        </div>

        {/* Consent analytics */}
        <Card data-testid="card-consent-analytics">
          <CardHeader>
            <div className="flex items-center gap-2">
              <BarChart3 className="h-5 w-5 text-muted-foreground" />
              <div>
                <CardTitle className="text-lg">Consent rates</CardTitle>
                <CardDescription>
                  {analytics ? `${analytics.totalSubscribers} subscriber(s) in scope` : "Opt-in share per data category"}
                </CardDescription>
              </div>
            </div>
          </CardHeader>
          <CardContent>
            {analyticsQ.isLoading ? (
              <Skeleton className="h-24 w-full" />
            ) : !analytics ? (
              <p className="text-sm text-muted-foreground">Analytics unavailable.</p>
            ) : (
              <div className="grid md:grid-cols-3 gap-4">
                {analytics.categories.map((c) => (
                  <div key={c.category} className="border rounded-md p-3 space-y-2" data-testid={`analytics-cat-${c.category}`}>
                    <p className="text-sm font-medium">{CONSENT_TITLES[c.category] ?? c.category}</p>
                    <Progress value={c.rate} className="h-2" />
                    <p className="text-xs text-muted-foreground">
                      {c.rate}% opted in · {c.granted} granted / {c.revoked} revoked
                    </p>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>

        {/* Offer engagement */}
        <Card data-testid="card-offer-engagement">
          <CardHeader>
            <div className="flex items-center gap-2">
              <Gift className="h-5 w-5 text-muted-foreground" />
              <div>
                <CardTitle className="text-lg">Offer engagement</CardTitle>
                <CardDescription>Subscriber responses per offer</CardDescription>
              </div>
            </div>
          </CardHeader>
          <CardContent>
            {analyticsQ.isLoading ? (
              <Skeleton className="h-24 w-full" />
            ) : (analytics?.offers ?? []).length === 0 ? (
              <p className="text-sm text-muted-foreground">No offers yet.</p>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Offer</TableHead>
                    <TableHead>Brand</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead className="text-right">Interested</TableHead>
                    <TableHead className="text-right">Accepted</TableHead>
                    <TableHead className="text-right">Dismissed</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {analytics!.offers.map((o) => (
                    <TableRow key={o.offerId} data-testid={`engagement-row-${o.offerId}`}>
                      <TableCell className="font-medium">{o.title}</TableCell>
                      <TableCell>{o.brandName ?? "All brands"}</TableCell>
                      <TableCell>
                        <Badge variant={o.status === "active" ? "default" : "secondary"} className="text-[10px]">
                          {o.status}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-right">{o.interested}</TableCell>
                      <TableCell className="text-right">{o.accepted}</TableCell>
                      <TableCell className="text-right">{o.dismissed}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>

        {/* Offers catalog */}
        <Card data-testid="card-offers-catalog">
          <CardHeader>
            <CardTitle className="text-lg">Offers catalog</CardTitle>
            <CardDescription>
              Offers appear in Network 360 → Overview only when they match the brand, plan, and consent requirements.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {offersQ.isLoading ? (
              <Skeleton className="h-24 w-full" />
            ) : offers.length === 0 ? (
              <p className="text-sm text-muted-foreground" data-testid="text-no-offers">
                No offers yet. Create the first one to start the value exchange.
              </p>
            ) : (
              <div className="space-y-2">
                {offers.map((o) => (
                  <div key={o.id} className="border rounded-md p-3 flex items-start justify-between gap-3 flex-wrap" data-testid={`offer-row-${o.id}`}>
                    <div className="space-y-1 min-w-0 flex-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-sm font-medium">{o.title}</span>
                        <Badge variant="secondary" className="text-[10px]">{CATEGORY_LABELS[o.category] ?? o.category}</Badge>
                        <Badge variant={o.status === "active" ? "default" : "outline"} className="text-[10px]">{o.status}</Badge>
                        <Badge variant="outline" className="text-[10px]">{o.brandName ?? "All brands"}</Badge>
                      </div>
                      <p className="text-xs text-muted-foreground line-clamp-2">{o.description}</p>
                      <p className="text-xs text-muted-foreground">
                        {o.requiredConsentCategory
                          ? `Requires consent: ${CONSENT_TITLES[o.requiredConsentCategory] ?? o.requiredConsentCategory}`
                          : "No consent required"}
                        {" · "}
                        {o.eligiblePlanIds.length === 0 ? "All plans" : `${o.eligiblePlanIds.length} plan(s)`}
                      </p>
                    </div>
                    <div className="flex items-center gap-1">
                      <Button variant="ghost" size="icon" onClick={() => openEdit(o)} data-testid={`button-edit-offer-${o.id}`}>
                        <Edit className="h-4 w-4" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        disabled={remove.isPending}
                        onClick={() => {
                          if (window.confirm(`Delete offer "${o.title}"? Subscriber responses will be removed too.`)) {
                            remove.mutate(o.id);
                          }
                        }}
                        data-testid={`button-delete-offer-${o.id}`}
                      >
                        <Trash2 className="h-4 w-4 text-destructive" />
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Create / edit dialog */}
      <Dialog open={dialogOpen} onOpenChange={(o) => { setDialogOpen(o); if (!o) { setEditing(null); setForm(EMPTY_FORM); } }}>
        <DialogContent className="max-w-lg max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{editing ? "Edit offer" : "New offer"}</DialogTitle>
            <DialogDescription>
              Offers are shown to eligible subscribers in Network 360 → Overview.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="offer-title">Title</Label>
              <Input
                id="offer-title"
                value={form.title}
                onChange={(e) => setForm({ ...form, title: e.target.value })}
                placeholder="Device protection — 2 months free"
                data-testid="input-offer-title"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="offer-desc">Description</Label>
              <Textarea
                id="offer-desc"
                value={form.description}
                onChange={(e) => setForm({ ...form, description: e.target.value })}
                placeholder="What the subscriber gets and why they're seeing it"
                rows={3}
                data-testid="input-offer-description"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label>Category</Label>
                <Select value={form.category} onValueChange={(v) => setForm({ ...form, category: v })}>
                  <SelectTrigger data-testid="select-offer-category">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {OFFER_CATEGORIES.map((c) => (
                      <SelectItem key={c} value={c}>{CATEGORY_LABELS[c] ?? c}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label>Status</Label>
                <Select value={form.status} onValueChange={(v) => setForm({ ...form, status: v })}>
                  <SelectTrigger data-testid="select-offer-status">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="active">Active</SelectItem>
                    <SelectItem value="paused">Paused</SelectItem>
                    <SelectItem value="archived">Archived</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="space-y-1.5">
              <Label>Brand scope</Label>
              <Select value={form.brandId || "all"} onValueChange={(v) => setForm({ ...form, brandId: v === "all" ? "" : v })}>
                <SelectTrigger data-testid="select-offer-brand">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All brands (global)</SelectItem>
                  {(brandsQ.data ?? []).map((b) => (
                    <SelectItem key={b.id} value={b.id}>{b.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label>Required consent</Label>
              <Select
                value={form.requiredConsentCategory || "none"}
                onValueChange={(v) => setForm({ ...form, requiredConsentCategory: v === "none" ? "" : v })}
              >
                <SelectTrigger data-testid="select-offer-consent">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">None — visible to everyone eligible</SelectItem>
                  {CONSENT_CATEGORIES.map((c) => (
                    <SelectItem key={c.id} value={c.id}>{c.title}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">
                The offer only appears for subscribers who have granted this data-sharing category.
              </p>
            </div>
            <div className="space-y-1.5">
              <Label>Eligible plans</Label>
              <p className="text-xs text-muted-foreground">Leave all unchecked to include every plan.</p>
              <div className="border rounded-md p-2 max-h-36 overflow-y-auto space-y-1.5">
                {plans.length === 0 ? (
                  <p className="text-xs text-muted-foreground">No plans found.</p>
                ) : (
                  plans.map((p) => (
                    <label key={p.id} className="flex items-center gap-2 text-sm cursor-pointer">
                      <Checkbox
                        checked={form.eligiblePlanIds.includes(p.id)}
                        onCheckedChange={(checked) =>
                          setForm({
                            ...form,
                            eligiblePlanIds: checked
                              ? [...form.eligiblePlanIds, p.id]
                              : form.eligiblePlanIds.filter((id) => id !== p.id),
                          })
                        }
                        data-testid={`checkbox-plan-${p.id}`}
                      />
                      {p.name}
                    </label>
                  ))
                )}
              </div>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDialogOpen(false)}>Cancel</Button>
            <Button
              onClick={() => save.mutate()}
              disabled={save.isPending || !form.title.trim() || !form.description.trim()}
              data-testid="button-save-offer"
            >
              {save.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" />}
              {editing ? "Save changes" : "Create offer"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
