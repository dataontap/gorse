import { useState, useEffect, type ReactNode } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Link, useSearch } from "wouter";
import {
  AlertTriangle,
  Loader2,
  Mail,
  MapPin,
  Phone,
  Search,
  Shield,
  ShieldCheck,
  Ticket,
  User as UserIcon,
} from "lucide-react";
import { AgentLayout } from "@/components/AgentLayout";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { SupportAgentChat } from "@/components/scoped-agents";
import { StaffLineActivation } from "@/components/staff-line-activation";
import { StaffPlanBalances } from "@/components/plan-balances";
import { StaffDataOffer } from "@/components/staff-data-offer";

type SearchHit = {
  id: string;
  email: string;
  firstName: string | null;
  lastName: string | null;
  name: string | null;
  role: string;
  enabled: boolean;
  phoneMasked: string | null;
  lineStatus: string | null;
  lastSeenAt: string | null;
};

type CrmDetail = {
  user: {
    id: string;
    email: string;
    firstName: string | null;
    lastName: string | null;
    name: string | null;
    role: string;
    enabled: boolean;
    phone: string | null;
    iccid: string | null;
    lineId: string | null;
    lineStatus: string | null;
    lineCountry: string | null;
    endUserId: string | null;
    lastSeenAt: string | null;
    lastIp: string | null;
    lastCity: string | null;
    lastCountry: string | null;
  };
  profile: any;
  addresses: any[];
  preferences: any;
  tickets: Array<{ id: number; ticketNumber: string; subject: string; status: string; priority: string; createdAt: string }>;
  subscriptions: any[];
  paymentMethods: Array<{ id: string; brand: string | null; last4: string | null; expMonth: number | null; expYear: number | null; isDefault: boolean; type: string | null }>;
  recentActivity: Array<{ id: string; action: string; timestamp: string; ipAddress: string | null }>;
  ackExpiresAt: string;
};

function displayName(u: { firstName: string | null; lastName: string | null; name: string | null; email: string }): string {
  const fn = [u.firstName, u.lastName].filter(Boolean).join(" ");
  return fn || u.name || u.email;
}

function OXIOUserIdLink({ userId, oxioEndUserId }: { userId: string; oxioEndUserId: string | null }) {
  if (!oxioEndUserId) return <span className="text-xs text-muted-foreground">—</span>;

  return (
    <Link href={`/admin/users/${userId}`} className="text-xs font-mono break-all underline underline-offset-2">
      {oxioEndUserId}
    </Link>
  );
}

export default function AgentCrm() {
  const { toast } = useToast();
  const search = useSearch();
  const [query, setQuery] = useState("");
  const [submitted, setSubmitted] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [ackOpen, setAckOpen] = useState(false);
  const [ackReason, setAckReason] = useState("");

  // Deep-link entry: /agent/crm?userId=<id> auto-selects the customer
  // detail. /agent/crm?q=<query> auto-runs the search.
  useEffect(() => {
    const params = new URLSearchParams(search);
    const userId = params.get("userId");
    const q = params.get("q");
    if (userId) {
      setSelectedId(userId);
      return;
    }
    if (q) {
      setQuery(q);
      setSubmitted(q);
    }
  }, [search]);

  const searchQ = useQuery<SearchHit[]>({
    queryKey: ["/api/agent-crm/users/search", submitted],
    queryFn: async () => {
      if (!submitted) return [];
      const r = await fetch(`/api/agent-crm/users/search?q=${encodeURIComponent(submitted)}`, { credentials: "include" });
      if (!r.ok) throw new Error(await r.text());
      return r.json();
    },
    enabled: submitted.length >= 2,
  });

  const detailQ = useQuery<CrmDetail | { code?: string; message?: string }>({
    queryKey: ["/api/agent-crm/users", selectedId],
    queryFn: async () => {
      const r = await fetch(`/api/agent-crm/users/${selectedId}`, { credentials: "include" });
      if (r.status === 428) {
        const body = await r.json().catch(() => ({}));
        return { code: "CPNI_REQUIRED", message: body?.message };
      }
      if (!r.ok) throw new Error(await r.text());
      return r.json();
    },
    enabled: !!selectedId,
    retry: false,
  });

  const ack = useMutation({
    mutationFn: (body: { reason: string }) =>
      apiRequest("POST", `/api/agent-crm/users/${selectedId}/cpni-ack`, body),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/agent-crm/users", selectedId] });
      setAckOpen(false);
      setAckReason("");
      toast({ title: "CPNI acknowledged", description: "Access granted for 30 minutes." });
    },
    onError: (e: Error) => toast({ title: "Failed", description: e.message, variant: "destructive" }),
  });

  const detail = detailQ.data && "user" in detailQ.data ? (detailQ.data as CrmDetail) : null;
  const cpniRequired = detailQ.data && "code" in detailQ.data && detailQ.data.code === "CPNI_REQUIRED";

  return (
    <AgentLayout>
      <div className="p-4 md:p-6 max-w-7xl mx-auto space-y-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight" data-testid="heading-agent-crm">Customer lookup</h1>
          <p className="text-sm text-muted-foreground">
            Search by name, email, or phone. Subscriber details are CPNI-protected — you must acknowledge before viewing.
          </p>
        </div>

        <SupportAgentChat />

        <Card>
          <CardContent className="p-3">
            <form
              className="flex gap-2"
              onSubmit={(e) => { e.preventDefault(); setSubmitted(query.trim()); setSelectedId(null); }}
            >
              <Input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="name, email, or phone (min 2 chars)"
                data-testid="input-crm-search"
              />
              <Button type="submit" disabled={query.trim().length < 2} data-testid="button-crm-search">
                <Search className="h-4 w-4 mr-1" /> Search
              </Button>
            </form>
          </CardContent>
        </Card>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {/* Results */}
          <Card className="md:col-span-1">
            <CardHeader className="pb-3">
              <CardTitle className="text-sm">Results {searchQ.data ? `(${searchQ.data.length})` : ""}</CardTitle>
            </CardHeader>
            <CardContent className="space-y-1 max-h-[640px] overflow-auto">
              {!submitted ? (
                <p className="text-sm text-muted-foreground">Enter a query to search.</p>
              ) : searchQ.isLoading ? (
                <Skeleton className="h-24" />
              ) : (searchQ.data?.length ?? 0) === 0 ? (
                <p className="text-sm text-muted-foreground">No matches.</p>
              ) : (
                searchQ.data!.map((u) => (
                  <button
                    key={u.id}
                    onClick={() => { setSelectedId(u.id); }}
                    className={`w-full text-left p-2 rounded-md hover:bg-accent ${selectedId === u.id ? "bg-accent" : ""}`}
                    data-testid={`row-search-${u.id}`}
                  >
                    <div className="flex items-center gap-2">
                      <UserIcon className="h-3.5 w-3.5 text-muted-foreground" />
                      <span className="font-medium text-sm truncate">{displayName(u)}</span>
                      <Badge variant="outline" className="ml-auto text-[10px] capitalize">{u.role}</Badge>
                    </div>
                    <div className="text-xs text-muted-foreground mt-1 truncate">{u.email}</div>
                    {u.phoneMasked && (
                      <div className="text-xs text-muted-foreground">{u.phoneMasked} · {u.lineStatus ?? "—"}</div>
                    )}
                  </button>
                ))
              )}
            </CardContent>
          </Card>

          {/* Detail */}
          <div className="md:col-span-2 space-y-4">
            {!selectedId ? (
              <Card>
                <CardContent className="p-12 text-center text-muted-foreground">
                  Select a result to view details.
                </CardContent>
              </Card>
            ) : detailQ.isLoading ? (
              <Skeleton className="h-64" />
            ) : cpniRequired ? (
              <Card className="border-amber-500/50 bg-amber-500/5">
                <CardHeader>
                  <CardTitle className="flex items-center gap-2 text-base">
                    <Shield className="h-5 w-5 text-amber-600" />
                    CPNI acknowledgement required
                  </CardTitle>
                  <CardDescription>
                    Customer Proprietary Network Information is regulated. To open this subscriber's record,
                    confirm you have a legitimate, ticket-related reason. Your acknowledgement is logged
                    against this user account and audited.
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <Button onClick={() => setAckOpen(true)} data-testid="button-open-ack">
                    <ShieldCheck className="h-4 w-4 mr-1" /> Acknowledge & open
                  </Button>
                </CardContent>
              </Card>
            ) : detail ? (
              <CrmDetailView detail={detail} onReAck={() => setAckOpen(true)} />
            ) : null}
          </div>
        </div>
      </div>

      <Dialog open={ackOpen} onOpenChange={setAckOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Shield className="h-5 w-5 text-amber-600" /> Confirm CPNI access
            </DialogTitle>
            <DialogDescription>
              State the business reason for accessing this customer's protected information. This will be recorded
              in the activity log on the subscriber's account.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="rounded-md border border-amber-500/50 bg-amber-500/10 p-3 text-xs">
              <AlertTriangle className="h-3.5 w-3.5 inline mr-1 text-amber-600" />
              I am accessing this account to assist the customer with a support request. I will not share or
              use this information outside of my work.
            </div>
            <div>
              <Label>Reason</Label>
              <Textarea
                rows={3}
                value={ackReason}
                onChange={(e) => setAckReason(e.target.value)}
                placeholder="e.g. Working ticket #12345 – customer reports failed activation"
                data-testid="input-ack-reason"
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setAckOpen(false)}>Cancel</Button>
            <Button
              onClick={() => ack.mutate({ reason: ackReason.trim() })}
              disabled={ackReason.trim().length < 3 || ack.isPending}
              data-testid="button-submit-ack"
            >
              {ack.isPending ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <ShieldCheck className="h-4 w-4 mr-1" />}
              Acknowledge
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </AgentLayout>
  );
}

function CrmDetailView({ detail, onReAck }: { detail: CrmDetail; onReAck: () => void }) {
  const u = detail.user;
  return (
    <>
      <Card>
        <CardHeader>
          <div className="flex items-center justify-between gap-3">
            <div>
              <CardTitle className="text-lg">{displayName(u)}</CardTitle>
              <CardDescription className="flex items-center gap-3 mt-1">
                <span className="flex items-center gap-1"><Mail className="h-3 w-3" /> {u.email}</span>
                {u.phone && <span className="flex items-center gap-1"><Phone className="h-3 w-3" /> {u.phone}</span>}
                {(u.lastCity || u.lastCountry) && (
                  <span className="flex items-center gap-1">
                    <MapPin className="h-3 w-3" /> {[u.lastCity, u.lastCountry].filter(Boolean).join(", ")}
                  </span>
                )}
              </CardDescription>
            </div>
            <div className="flex flex-col items-end gap-1">
              <div className="flex items-center gap-2">
                <Link
                  to={`/staff/user360/${u.id}`}
                  className="text-xs underline underline-offset-2 text-primary"
                  data-testid="link-crm-user360"
                >
                  User 360
                </Link>
                <Badge variant={u.enabled ? "default" : "destructive"} className="capitalize">{u.role}{u.enabled ? "" : " · disabled"}</Badge>
              </div>
              <button onClick={onReAck} className="text-[10px] text-muted-foreground hover:underline" data-testid="link-reack">
                CPNI ack expires {new Date(detail.ackExpiresAt).toLocaleTimeString()} · re-ack
              </button>
            </div>
          </div>
        </CardHeader>
        <CardContent className="text-sm grid grid-cols-2 md:grid-cols-3 gap-3">
          <Field label="Line status" value={u.lineStatus} />
          <Field label="Line country" value={u.lineCountry} />
          <Field label="ICCID" value={u.iccid} mono />
          <Field label="Line ID" value={u.lineId} mono />
                  <Field
                    label="Dot end-user"
                    value={<OXIOUserIdLink userId={u.id} oxioEndUserId={u.endUserId} />}
                    mono
                  />
          <Field label="Last seen" value={u.lastSeenAt ? new Date(u.lastSeenAt).toLocaleString() : null} />
        </CardContent>
      </Card>
      <StaffPlanBalances userId={u.id} cpniExpiresAt={detail.ackExpiresAt} onAcknowledge={onReAck} />
      <StaffDataOffer key={u.id} userId={u.id} />
      <StaffLineActivation userId={u.id} base="/api/agent-crm/users" />

      <Tabs defaultValue="tickets">
        <TabsList>
          <TabsTrigger value="tickets" data-testid="tab-crm-tickets">Tickets ({detail.tickets.length})</TabsTrigger>
          <TabsTrigger value="subscriptions" data-testid="tab-crm-subs">Subscriptions ({detail.subscriptions.length})</TabsTrigger>
          <TabsTrigger value="addresses" data-testid="tab-crm-addr">Addresses ({detail.addresses.length})</TabsTrigger>
          <TabsTrigger value="payment" data-testid="tab-crm-pay">Payment ({detail.paymentMethods.length})</TabsTrigger>
          <TabsTrigger value="activity" data-testid="tab-crm-activity">Activity</TabsTrigger>
        </TabsList>

        <TabsContent value="tickets" className="mt-3">
          <Card>
            <CardContent className="p-3 space-y-2">
              {detail.tickets.length === 0 ? (
                <p className="text-sm text-muted-foreground">No tickets.</p>
              ) : (
                detail.tickets.map((t) => (
                  <Link
                    key={t.id}
                    to={`/agent/tickets/${t.id}`}
                    className="block p-2 rounded-md hover:bg-accent border"
                    data-testid={`link-crm-ticket-${t.id}`}
                  >
                    <div className="flex items-center gap-2">
                      <Ticket className="h-3.5 w-3.5" />
                      <span className="font-medium text-sm">{t.ticketNumber}</span>
                      <Badge variant="outline" className="capitalize ml-auto">{t.status}</Badge>
                      <Badge variant="secondary" className="capitalize">{t.priority}</Badge>
                    </div>
                    <div className="text-xs text-muted-foreground mt-1">{t.subject}</div>
                  </Link>
                ))
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="subscriptions" className="mt-3">
          <Card>
            <CardContent className="p-3 space-y-2 text-sm">
              {detail.subscriptions.length === 0 ? (
                <p className="text-muted-foreground">No subscriptions.</p>
              ) : (
                detail.subscriptions.map((s: any) => (
                  <div key={s.id} className="border rounded-md p-2" data-testid={`row-crm-sub-${s.id}`}>
                    <div className="flex items-center gap-2">
                      <span className="font-medium">{s.plan?.name ?? s.planName ?? "Plan"}</span>
                      <Badge variant="outline" className="ml-auto capitalize">{s.status}</Badge>
                    </div>
                    <div className="text-xs text-muted-foreground mt-1">
                      {s.startDate ? new Date(s.startDate).toLocaleDateString() : "—"} →{" "}
                      {s.endDate ? new Date(s.endDate).toLocaleDateString() : "open"}
                    </div>
                  </div>
                ))
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="addresses" className="mt-3">
          <Card>
            <CardContent className="p-3 space-y-2 text-sm">
              {detail.addresses.length === 0 ? (
                <p className="text-muted-foreground">No addresses on file.</p>
              ) : (
                detail.addresses.map((a: any) => (
                  <div key={a.id} className="border rounded-md p-2" data-testid={`row-crm-addr-${a.id}`}>
                    <div className="font-medium capitalize">{a.label || a.type || "Address"}</div>
                    <div className="text-xs text-muted-foreground">
                      {[a.line1, a.line2, a.city, a.state, a.postalCode, a.country].filter(Boolean).join(", ")}
                    </div>
                  </div>
                ))
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="payment" className="mt-3">
          <Card>
            <CardContent className="p-3 space-y-2 text-sm">
              {detail.paymentMethods.length === 0 ? (
                <p className="text-muted-foreground">No payment methods.</p>
              ) : (
                detail.paymentMethods.map((p) => (
                  <div key={p.id} className="border rounded-md p-2 flex items-center gap-2" data-testid={`row-crm-pay-${p.id}`}>
                    <span className="capitalize font-medium">{p.brand ?? p.type ?? "Card"}</span>
                    <span className="text-xs text-muted-foreground">•••• {p.last4 ?? "----"}</span>
                    {p.expMonth && p.expYear && (
                      <span className="text-xs text-muted-foreground">exp {String(p.expMonth).padStart(2, "0")}/{String(p.expYear).slice(-2)}</span>
                    )}
                    {p.isDefault && <Badge variant="outline" className="ml-auto">default</Badge>}
                  </div>
                ))
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="activity" className="mt-3">
          <Card>
            <CardContent className="p-3 space-y-1 text-xs">
              {detail.recentActivity.length === 0 ? (
                <p className="text-muted-foreground">No recent activity.</p>
              ) : (
                detail.recentActivity.map((a) => (
                  <div key={a.id} className="border-b last:border-0 py-1.5" data-testid={`row-crm-activity-${a.id}`}>
                    <div className="flex items-center gap-2">
                      <span className="text-muted-foreground">{new Date(a.timestamp).toLocaleString()}</span>
                      {a.ipAddress && <span className="text-muted-foreground">· {a.ipAddress}</span>}
                    </div>
                    <div>{a.action}</div>
                  </div>
                ))
              )}
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
    </>
  );
}

function Field({ label, value, mono }: { label: string; value: ReactNode; mono?: boolean }) {
  return (
    <div>
      <div className="text-[10px] uppercase tracking-wide text-muted-foreground">{label}</div>
      <div className={mono ? "font-mono text-xs break-all" : "text-sm"}>{value || "—"}</div>
    </div>
  );
}
