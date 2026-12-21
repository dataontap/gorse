// Task #704 — Growth KPIs: first-day attaches, invitations, role dynamics.
// Shared between the Admin Dashboard Business KPIs section (BusinessKpi
// period selector) and the WNOC Network tab (1H–30D range buttons + Live).
import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { MetricInfo } from "@/components/metric-info";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";
import {
  ArrowUpRight,
  ArrowDownRight,
  Minus,
  Sparkles,
  MailPlus,
  Users,
  Send,
  Loader2,
} from "lucide-react";
import type { BusinessKpiPeriod } from "@/components/BusinessKpisSection";

interface GrowthKpiCard {
  current: number;
  previous: number;
  delta: number;
  deltaPct: number | null;
}

interface FirstDayAttachUser {
  id: string;
  name: string;
  email: string;
  role: string;
  firstAttachAt: string;
  phoneNumber: string | null;
  lineStatus: string | null;
}

interface GrowthKpisResponse {
  demo?: boolean;
  period: string;
  window: { start: string; end: string; previousStart: string; previousEnd: string };
  firstDayAttaches: GrowthKpiCard & { users: FirstDayAttachUser[] };
  invitations: {
    sent: GrowthKpiCard;
    accepted: GrowthKpiCard;
    acceptanceRate: number | null;
    previousAcceptanceRate: number | null;
  };
  roles: Array<{ role: string; total: number; added: number; previousAdded: number }>;
}

const ROLE_LABELS: Record<string, string> = {
  user: "Users",
  tester: "Testers",
  admin: "Admins",
  owner: "Owners",
  agent: "Agents",
  partner: "Partners",
  curp: "CURP",
};

function Delta({ delta, deltaPct, testId }: { delta: number; deltaPct: number | null; testId: string }) {
  const color = delta === 0
    ? "text-muted-foreground"
    : delta > 0
      ? "text-green-600 dark:text-green-400"
      : "text-red-600 dark:text-red-400";
  const Arrow = delta === 0 ? Minus : delta > 0 ? ArrowUpRight : ArrowDownRight;
  const pctText = deltaPct === null ? "—" : `${deltaPct > 0 ? "+" : ""}${deltaPct}%`;
  return (
    <span className={`flex items-center gap-1 text-xs ${color}`} data-testid={`text-${testId}-delta`}>
      <Arrow className="h-3 w-3" />
      {pctText}
    </span>
  );
}

function defaultGreeting(name: string): string {
  const first = (name || "").trim().split(/\s+/)[0] || "there";
  return `Hi ${first}, welcome to the network! Today is your first day connected with us — if you need anything at all, we're one message away. Enjoy!`;
}

interface GrowthKpisSectionProps {
  period: BusinessKpiPeriod;
  isLive?: boolean;
}

export function GrowthKpisSection({ period, isLive = false }: GrowthKpisSectionProps) {
  const { toast } = useToast();
  const [drillOpen, setDrillOpen] = useState(false);
  const [greetTarget, setGreetTarget] = useState<FirstDayAttachUser | null>(null);
  const [greeting, setGreeting] = useState("");

  const { data } = useQuery<GrowthKpisResponse>({
    queryKey: ["/api/admin/growth-kpis", period],
    queryFn: async () => {
      const res = await fetch(`/api/admin/growth-kpis?period=${period}`, { credentials: "include" });
      if (!res.ok) throw new Error("Failed to load growth KPIs");
      return res.json();
    },
    refetchInterval: isLive ? 30000 : false,
  });

  const greetMutation = useMutation({
    mutationFn: async ({ userId, body }: { userId: string; body: string }) => {
      const res = await apiRequest("POST", `/api/admin/users/${userId}/oxio/send-greeting`, { body });
      return res.json();
    },
    onSuccess: (result: { message?: string }) => {
      setGreetTarget(null);
      toast({ title: "Greeting sent", description: result?.message || "The greeting was delivered." });
    },
    onError: (error: Error) => {
      toast({ title: "Greeting failed", description: error.message, variant: "destructive" });
    },
  });

  const zero: GrowthKpiCard = { current: 0, previous: 0, delta: 0, deltaPct: null };
  const d: GrowthKpisResponse = data ?? {
    period,
    window: { start: "", end: "", previousStart: "", previousEnd: "" },
    firstDayAttaches: { ...zero, users: [] },
    invitations: { sent: zero, accepted: zero, acceptanceRate: null, previousAcceptanceRate: null },
    roles: [],
  };
  const isDemo = !!d.demo;
  const maxAdded = Math.max(1, ...d.roles.map((r) => r.added));

  const openGreeting = (u: FirstDayAttachUser) => {
    setGreetTarget(u);
    setGreeting(defaultGreeting(u.name));
  };

  return (
    <div data-testid="section-growth-kpis">
      <div className="mb-3 flex items-center gap-2">
        <Sparkles className="h-4 w-4 text-muted-foreground" />
        <h3 className="text-sm font-semibold">Growth</h3>
        {isDemo && (
          <Badge
            variant="outline"
            className="text-[10px] font-normal text-muted-foreground border-dashed"
            title="Sample data shown until live feeds are connected"
            data-testid="badge-growth-kpis-demo"
          >
            Demo data
          </Badge>
        )}
      </div>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {/* First-Day Attaches */}
        <Card data-testid="card-kpi-first-day-attaches">
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <div className="flex items-center gap-2">
              <CardTitle className="text-sm font-medium">First-Day Attaches</CardTitle>
              <MetricInfo metricId="growth-first-day-attaches" isDemo={isDemo} />
            </div>
            <Sparkles className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold" data-testid="text-kpi-first-day-attaches-value">
              {d.firstDayAttaches.current}
            </div>
            <div className="mt-1 flex items-center gap-2 text-xs">
              <Delta delta={d.firstDayAttaches.delta} deltaPct={d.firstDayAttaches.deltaPct} testId="kpi-first-day-attaches" />
              <span className="text-muted-foreground">Prev: {d.firstDayAttaches.previous}</span>
            </div>
            <p className="mt-1 text-[11px] text-muted-foreground">
              Users whose first line went active in the window
            </p>
            <Button
              variant="outline"
              size="sm"
              className="mt-2 text-xs"
              onClick={() => setDrillOpen(true)}
              disabled={d.firstDayAttaches.users.length === 0}
              data-testid="button-first-day-attaches-drill"
            >
              <Users className="h-3.5 w-3.5 mr-1.5" />
              View users ({d.firstDayAttaches.users.length})
            </Button>
          </CardContent>
        </Card>

        {/* Invitations */}
        <Card data-testid="card-kpi-invitations">
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <div className="flex items-center gap-2">
              <CardTitle className="text-sm font-medium">Invitations</CardTitle>
              <MetricInfo metricId="growth-invitations" isDemo={isDemo} />
            </div>
            <MailPlus className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold" data-testid="text-kpi-invitations-value">
              {d.invitations.sent.current}
              <span className="text-base font-semibold text-muted-foreground"> sent</span>
              {" · "}
              {d.invitations.accepted.current}
              <span className="text-base font-semibold text-muted-foreground"> accepted</span>
            </div>
            <div className="mt-1 flex items-center gap-2 text-xs">
              <Delta delta={d.invitations.sent.delta} deltaPct={d.invitations.sent.deltaPct} testId="kpi-invitations-sent" />
              <span className="text-muted-foreground">
                Prev: {d.invitations.sent.previous} sent · {d.invitations.accepted.previous} accepted
              </span>
            </div>
            <p className="mt-1 text-[11px] text-muted-foreground" data-testid="text-kpi-invitations-rate">
              Acceptance rate of invites sent in window: {d.invitations.acceptanceRate === null ? "—" : `${d.invitations.acceptanceRate}%`}
              {d.invitations.previousAcceptanceRate !== null && (
                <> (prev {d.invitations.previousAcceptanceRate}%)</>
              )}
            </p>
          </CardContent>
        </Card>

        {/* Roles */}
        <Card data-testid="card-kpi-roles">
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <div className="flex items-center gap-2">
              <CardTitle className="text-sm font-medium">Roles</CardTitle>
              <MetricInfo metricId="growth-roles" isDemo={isDemo} />
            </div>
            <Users className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="space-y-1.5">
              {d.roles.map((r) => (
                <div key={r.role} className="flex items-center gap-2 text-xs" data-testid={`row-role-${r.role}`}>
                  <span className="w-16 shrink-0 text-muted-foreground">{ROLE_LABELS[r.role] || r.role}</span>
                  <span className="w-12 shrink-0 font-semibold tabular-nums">{r.total.toLocaleString()}</span>
                  <div className="h-1.5 flex-1 rounded-full bg-muted overflow-hidden">
                    <div
                      className="h-full rounded-full bg-blue-500"
                      style={{ width: `${Math.min(100, (r.added / maxAdded) * 100)}%` }}
                    />
                  </div>
                  <span
                    className={`w-14 shrink-0 text-right tabular-nums ${r.added > 0 ? "text-green-600 dark:text-green-400" : "text-muted-foreground"}`}
                    title={`Added this window (prev: ${r.previousAdded})`}
                  >
                    +{r.added}
                  </span>
                </div>
              ))}
              {d.roles.length === 0 && <p className="text-xs text-muted-foreground">No data</p>}
            </div>
            <p className="mt-2 text-[11px] text-muted-foreground">Current totals · new in window</p>
          </CardContent>
        </Card>
      </div>

      {/* Drill-in: first-day users */}
      <Dialog open={drillOpen} onOpenChange={setDrillOpen}>
        <DialogContent className="max-w-2xl max-h-[80vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>First-day subscribers</DialogTitle>
            <DialogDescription>
              Users whose first line went active in the selected window. Send them a personal greeting.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            {d.firstDayAttaches.users.map((u) => (
              <div
                key={u.id}
                className="flex items-center justify-between gap-3 rounded-lg border p-3"
                data-testid={`row-first-day-user-${u.id}`}
              >
                <div className="min-w-0">
                  <div className="font-medium text-sm truncate">{u.name || u.email}</div>
                  <div className="text-xs text-muted-foreground truncate">
                    {u.email}
                    {u.phoneNumber ? ` · ${u.phoneNumber}` : ""}
                  </div>
                  <div className="text-[11px] text-muted-foreground">
                    First attach: {new Date(u.firstAttachAt).toLocaleString()}
                    {u.lineStatus ? ` · ${u.lineStatus}` : ""}
                  </div>
                </div>
                <Button
                  size="sm"
                  onClick={() => openGreeting(u)}
                  disabled={isDemo}
                  title={isDemo ? "Demo data — greeting disabled" : "Send a custom greeting"}
                  data-testid={`button-send-greeting-${u.id}`}
                >
                  <Send className="h-3.5 w-3.5 mr-1.5" />
                  Send greeting
                </Button>
              </div>
            ))}
            {d.firstDayAttaches.users.length === 0 && (
              <p className="py-6 text-center text-sm text-muted-foreground">No first-day users in this window.</p>
            )}
          </div>
        </DialogContent>
      </Dialog>

      {/* Greeting compose + confirm */}
      <Dialog open={!!greetTarget} onOpenChange={(open) => { if (!open) setGreetTarget(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Send greeting to {greetTarget?.name || greetTarget?.email}</DialogTitle>
            <DialogDescription>
              Delivered as an SMS to their active line, or as an in-app notification when no line is available.
              Recorded as an agent action.
            </DialogDescription>
          </DialogHeader>
          <Textarea
            value={greeting}
            onChange={(e) => setGreeting(e.target.value)}
            maxLength={500}
            rows={4}
            data-testid="input-greeting-body"
          />
          <div className="text-right text-xs text-muted-foreground">{greeting.length}/500</div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setGreetTarget(null)} disabled={greetMutation.isPending}>
              Cancel
            </Button>
            <Button
              onClick={() => {
                if (greetTarget && greeting.trim()) {
                  greetMutation.mutate({ userId: greetTarget.id, body: greeting.trim() });
                }
              }}
              disabled={!greeting.trim() || greetMutation.isPending}
              data-testid="button-confirm-send-greeting"
            >
              {greetMutation.isPending ? (
                <>
                  <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                  Sending…
                </>
              ) : (
                <>
                  <Send className="h-4 w-4 mr-2" />
                  Send greeting
                </>
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

// Map the WNOC hour-count range values ("1"|"6"|...|"720") onto the Business
// KPI period tokens so the same endpoint serves both surfaces.
export function wnocRangeToPeriod(range: string): BusinessKpiPeriod {
  const map: Record<string, BusinessKpiPeriod> = {
    "1": "1h",
    "6": "6h",
    "12": "12h",
    "24": "24h",
    "48": "48h",
    "168": "7d",
    "720": "30d",
  };
  return map[range] ?? "24h";
}
