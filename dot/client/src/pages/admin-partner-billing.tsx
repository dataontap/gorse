import { useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Link, useLocation } from "wouter";
import { cn } from "@/lib/utils";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import {
  ArrowLeft,
  Receipt,
  Boxes,
  FileSpreadsheet,
  PlayCircle,
  ScrollText,
  ShieldCheck,
  Globe,
  Layers,
  Plus,
  Trash2,
  Pencil,
  Send,
  CheckCircle2,
  XCircle,
  GitBranch,
  Archive,
  Power,
  AlertTriangle,
  Lock,
  EyeOff,
  Clock,
} from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";

// ---------------------------------------------------------------------------
// Shared types (Phase 1 — kept local; mirror shared/schema billing types)
// ---------------------------------------------------------------------------

interface BillingModel {
  id: string;
  code: string;
  name: string;
  category: string;
  description: string | null;
  requiredInputs: string[];
  prorationStrategy: string;
  overageBehavior: string;
  handlerRef: string | null;
  version: number;
  status: string;
}

interface BillingRoleAssignment {
  id: string;
  userId: string;
  billingRole: string;
  userEmail: string | null;
  userName: string | null;
  userRole: string | null;
  createdAt: string;
}

interface CrmUser {
  id: string;
  email: string;
  name?: string | null;
  role?: string | null;
}

const BILLING_ROLE_LABELS: Record<string, string> = {
  ops_admin: "Operations Admin",
  finance: "Finance",
  rev_assurance: "Revenue Assurance",
  engineering: "Engineering (read-only)",
};

interface Brand {
  id: string;
  name: string;
}

interface SpecComponent {
  modelCode: string;
  label: string;
  notes?: string;
  rateTableId?: string;
}

interface BillingSpecRow {
  id: string;
  brandId: string | null;
  contractId: string | null;
  name: string;
  spec: { components?: SpecComponent[] } | null;
  amendmentPolicy: string;
  effectiveFrom: string | null;
  effectiveTo: string | null;
  status: string;
  version: number;
  parentSpecId: string | null;
  approvedByUserId: string | null;
  approvedAt: string | null;
  createdAt: string;
}

interface RateEntry {
  key: string;
  description?: string;
  rateCents: number;
  unit?: string;
}

interface RateTableRow {
  id: string;
  name: string;
  tableType: string;
  currency: string;
  rates: RateEntry[] | null;
  version: number;
  status: string;
  effectiveFrom: string | null;
  effectiveTo: string | null;
  createdAt: string;
}

const SPEC_STATUS_VARIANT: Record<string, "default" | "secondary" | "outline" | "destructive"> = {
  draft: "secondary",
  pending_review: "outline",
  approved: "default",
  rejected: "destructive",
};

const RATE_STATUS_VARIANT: Record<string, "default" | "secondary" | "outline" | "destructive"> = {
  draft: "secondary",
  active: "default",
  archived: "outline",
};

const AMENDMENT_POLICY_LABELS: Record<string, string> = {
  next_cycle: "Next cycle",
  prorated_daily: "Prorated daily",
  manual: "Manual",
};

const CATEGORY_LABELS: Record<string, string> = {
  recurring: "Recurring",
  one_time: "One-Time",
  usage: "Usage",
  commitment: "Commitment",
  professional_services: "Professional Services",
  composite: "Composite",
};

// ---------------------------------------------------------------------------
// Shared layout
// ---------------------------------------------------------------------------

export const BILLING_TABS = [
  { label: "Overview", href: "/admin/billing" },
  { label: "Runs", href: "/admin/billing/runs" },
  { label: "Invoice Review", href: "/admin/billing/invoices" },
  { label: "Billing Specs", href: "/admin/billing/specs" },
  { label: "Model Registry", href: "/admin/billing/models" },
  { label: "Rate Tables", href: "/admin/billing/rate-tables" },
  { label: "Override Console", href: "/admin/billing/overrides" },
  { label: "Audit Trail", href: "/admin/billing/audit" },
  { label: "Roles", href: "/admin/billing/roles" },
];

function BillingTabs() {
  const [location] = useLocation();
  return (
    <div className="border-b mb-6 overflow-x-auto">
      <nav className="-mb-px flex gap-1 min-w-max" aria-label="Partner Billing sections">
        {BILLING_TABS.map((tab) => {
          const active = location === tab.href;
          return (
            <Link
              key={tab.href}
              href={tab.href}
              data-testid={`tab-billing-${tab.href.split("/").pop()}`}
              className={cn(
                "whitespace-nowrap border-b-2 px-3 py-2 text-sm font-medium transition-colors",
                active
                  ? "border-indigo-600 text-indigo-600 dark:text-indigo-400"
                  : "border-transparent text-muted-foreground hover:text-foreground hover:border-muted-foreground/40",
              )}
              aria-current={active ? "page" : undefined}
            >
              {tab.label}
            </Link>
          );
        })}
      </nav>
    </div>
  );
}

function BillingShell({
  icon: Icon,
  title,
  description,
  children,
}: {
  icon: any;
  title: string;
  description: string;
  children: React.ReactNode;
}) {
  return (
    <div className="container mx-auto px-4 py-8 max-w-6xl">
      <Link href="/admin" data-testid="link-back-admin">
        <Button variant="ghost" size="sm" className="mb-4 -ml-2">
          <ArrowLeft className="h-4 w-4 mr-2" /> Back to Admin
        </Button>
      </Link>
      <div className="flex items-start gap-3 mb-6">
        <div className="rounded-lg bg-indigo-100 dark:bg-indigo-950 p-2 text-indigo-600 dark:text-indigo-400">
          <Icon className="h-6 w-6" />
        </div>
        <div>
          <h1 className="text-2xl font-bold tracking-tight">{title}</h1>
          <p className="text-muted-foreground text-sm mt-1">{description}</p>
        </div>
      </div>
      <BillingTabs />
      {children}
    </div>
  );
}

function PhaseNotice() {
  return (
    <Badge variant="outline" className="border-amber-400 text-amber-700 dark:text-amber-400">
      Phase 1 — foundation
    </Badge>
  );
}

function EmptyPlaceholder({
  icon: Icon,
  title,
  body,
}: {
  icon: any;
  title: string;
  body: string;
}) {
  return (
    <Card>
      <CardContent className="flex flex-col items-center justify-center text-center py-16">
        <div className="rounded-full bg-muted p-4 mb-4">
          <Icon className="h-8 w-8 text-muted-foreground" />
        </div>
        <h3 className="font-semibold text-lg">{title}</h3>
        <p className="text-muted-foreground text-sm mt-2 max-w-md">{body}</p>
        <div className="mt-4">
          <PhaseNotice />
        </div>
      </CardContent>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// 0. Overview (landing page)
// ---------------------------------------------------------------------------

type OverviewSection = {
  icon: any;
  title: string;
  href: string;
  description: string;
  status: "available" | "awaiting-engine";
};

export const OVERVIEW_SECTIONS: OverviewSection[] = [
  {
    icon: PlayCircle,
    title: "Runs",
    href: "/admin/billing/runs",
    description:
      "Kick off and watch each month's wholesale billing run. A run takes a snapshot of usage, checks that every brand's data is ready, then produces draft invoices.",
    status: "awaiting-engine",
  },
  {
    icon: Receipt,
    title: "Invoice Review",
    href: "/admin/billing/invoices",
    description:
      "Check draft invoices before they go out. Finance and Revenue Assurance each sign off, and larger adjustments need a second approver — so nothing is billed by one person alone.",
    status: "awaiting-engine",
  },
  {
    icon: FileSpreadsheet,
    title: "Billing Specs",
    href: "/admin/billing/specs",
    description:
      "Turn a brand's wholesale contract into a billing spec — the set of charges and rates we bill them by. Specs are versioned and approved, and any change creates a new version.",
    status: "available",
  },
  {
    icon: Boxes,
    title: "Model Registry",
    href: "/admin/billing/models",
    description:
      "The catalog of charge types (M01–M11) — flat fees, monthly charges, usage, international calling and roaming, minimum-spend true-ups, and combinations. These are the building blocks every spec is made from.",
    status: "available",
  },
  {
    icon: Globe,
    title: "Rate Tables",
    href: "/admin/billing/rate-tables",
    description:
      "Versioned price lists for international long-distance (by zone) and roaming (by country). A spec points at a rate table to price that kind of usage.",
    status: "available",
  },
  {
    icon: Power,
    title: "Override Console",
    href: "/admin/billing/overrides",
    description:
      "Apply a credit or adjustment to an invoice with a reason on record. Larger changes require a second approver before they take effect.",
    status: "awaiting-engine",
  },
  {
    icon: ScrollText,
    title: "Audit Trail",
    href: "/admin/billing/audit",
    description:
      "A complete, time-stamped history of every billing action — who did what and when — across specs, rate tables, roles, and approvals.",
    status: "available",
  },
  {
    icon: ShieldCheck,
    title: "Roles",
    href: "/admin/billing/roles",
    description:
      "Decide who can do what in billing: assign Operations Admin, Finance, Revenue Assurance, or read-only Engineering access.",
    status: "available",
  },
];

type OverviewCount = {
  label: string;
  href: string;
  query: ReturnType<typeof useQuery<unknown[]>>;
};

function OverviewCountCard({ label, href, query }: OverviewCount) {
  const { data, isLoading, isError } = query;
  return (
    <Link href={href} data-testid={`card-count-${href.split("/").pop()}`}>
      <Card className="h-full transition-colors hover:border-indigo-400 hover:bg-muted/30 cursor-pointer">
        <CardContent className="p-4">
          {isLoading ? (
            <Skeleton className="h-8 w-12" />
          ) : isError ? (
            <div className="text-2xl font-semibold text-muted-foreground" data-testid={`text-count-${href.split("/").pop()}`}>
              —
            </div>
          ) : (
            <div className="text-2xl font-semibold" data-testid={`text-count-${href.split("/").pop()}`}>
              {Array.isArray(data) ? data.length : 0}
            </div>
          )}
          <div className="text-sm text-muted-foreground mt-1">{label}</div>
        </CardContent>
      </Card>
    </Link>
  );
}

function BillingOverviewCounts() {
  const specsQuery = useQuery<BillingSpecRow[]>({ queryKey: ["/api/admin/billing/specs"] });
  const rateTablesQuery = useQuery<RateTableRow[]>({ queryKey: ["/api/admin/billing/rate-tables"] });
  const modelsQuery = useQuery<BillingModel[]>({ queryKey: ["/api/admin/billing/models"] });
  const rolesQuery = useQuery<BillingRoleAssignment[]>({ queryKey: ["/api/admin/billing/roles"] });

  const counts: OverviewCount[] = [
    { label: "Billing specs", href: "/admin/billing/specs", query: specsQuery as ReturnType<typeof useQuery<unknown[]>> },
    { label: "Rate tables", href: "/admin/billing/rate-tables", query: rateTablesQuery as ReturnType<typeof useQuery<unknown[]>> },
    { label: "Charge types", href: "/admin/billing/models", query: modelsQuery as ReturnType<typeof useQuery<unknown[]>> },
    { label: "Assigned roles", href: "/admin/billing/roles", query: rolesQuery as ReturnType<typeof useQuery<unknown[]>> },
  ];

  return (
    <div className="grid gap-4 grid-cols-2 md:grid-cols-4 mb-6">
      {counts.map((c) => (
        <OverviewCountCard key={c.href} {...c} />
      ))}
    </div>
  );
}

export function BillingOverview() {
  return (
    <BillingShell
      icon={Layers}
      title="Partner Billing"
      description="Bill the brands (partners) that run on our network for the wholesale service they use."
    >
      <Card className="mb-6">
        <CardHeader>
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <CardTitle className="text-lg">How partner billing works</CardTitle>
            <PhaseNotice />
          </div>
        </CardHeader>
        <CardContent className="text-sm text-muted-foreground space-y-3 leading-relaxed">
          <p>
            Partner (wholesale) billing is how we charge each brand that operates
            on our network. Every brand has a contract that says what they pay
            for — line activations, monthly charges per line or plan, data and
            voice usage, international calling and roaming, minimum spend, and
            professional services.
          </p>
          <p>
            We capture those contract terms as a <strong>billing spec</strong>{" "}
            built from reusable <strong>charge types</strong> (the model
            registry), with international usage priced from versioned{" "}
            <strong>rate tables</strong>. Each month a <strong>billing run</strong>{" "}
            snapshots usage and produces draft <strong>invoices</strong>, which
            Finance and Revenue Assurance review and approve. Credits and
            adjustments go through the <strong>override console</strong>, and{" "}
            <strong>everything is recorded in the audit trail</strong>. Who can do
            each of these is controlled by billing <strong>roles</strong>.
          </p>
          <p>
            This area is in <strong>Phase 1</strong>: the foundation — specs, rate
            tables, the charge-type catalog, roles, and the audit trail — is in
            place now. The engine that actually calculates runs, invoices, and
            overrides arrives in a later phase, so those screens stay empty until
            then.
          </p>
        </CardContent>
      </Card>

      <BillingOverviewCounts />

      <div className="grid gap-4 md:grid-cols-2">
        {OVERVIEW_SECTIONS.map((s) => (
          <Link key={s.href} href={s.href} data-testid={`card-overview-${s.href.split("/").pop()}`}>
            <Card className="h-full transition-colors hover:border-indigo-400 hover:bg-muted/30 cursor-pointer">
              <CardHeader className="pb-3">
                <div className="flex items-center justify-between gap-2">
                  <CardTitle className="text-base flex items-center gap-2">
                    <span className="rounded-md bg-indigo-100 dark:bg-indigo-950 p-1.5 text-indigo-600 dark:text-indigo-400">
                      <s.icon className="h-4 w-4" />
                    </span>
                    {s.title}
                  </CardTitle>
                  {s.status === "available" ? (
                    <Badge variant="outline" className="border-emerald-400 text-emerald-700 dark:text-emerald-400">
                      Available
                    </Badge>
                  ) : (
                    <Badge variant="outline" className="border-amber-400 text-amber-700 dark:text-amber-400">
                      Awaiting engine
                    </Badge>
                  )}
                </div>
                <CardDescription className="mt-2">{s.description}</CardDescription>
              </CardHeader>
            </Card>
          </Link>
        ))}
      </div>
    </BillingShell>
  );
}

// ---------------------------------------------------------------------------
// 1. Model Registry (functional)
// ---------------------------------------------------------------------------

export function BillingModelRegistry() {
  const { data: models, isLoading } = useQuery<BillingModel[]>({
    queryKey: ["/api/admin/billing/models"],
  });

  return (
    <BillingShell
      icon={Boxes}
      title="Billing Model Registry"
      description="The catalog of wholesale billing models (M01–M11). Each model declares its required inputs, proration, and overage behavior."
    >
      {isLoading ? (
        <div className="space-y-3">
          {[...Array(4)].map((_, i) => (
            <Skeleton key={i} className="h-16 w-full" />
          ))}
        </div>
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {(models ?? []).map((m) => (
            <Card key={m.id} data-testid={`card-model-${m.code}`}>
              <CardHeader className="pb-3">
                <div className="flex items-center justify-between">
                  <CardTitle className="text-base flex items-center gap-2">
                    <Badge variant="secondary">{m.code}</Badge>
                    {m.name}
                  </CardTitle>
                  <Badge variant={m.status === "active" ? "default" : "outline"}>
                    {m.status}
                  </Badge>
                </div>
                <CardDescription>{m.description}</CardDescription>
              </CardHeader>
              <CardContent className="text-sm space-y-2">
                <div className="flex flex-wrap gap-2">
                  <Badge variant="outline">{CATEGORY_LABELS[m.category] ?? m.category}</Badge>
                  <Badge variant="outline">proration: {m.prorationStrategy}</Badge>
                  <Badge variant="outline">overage: {m.overageBehavior}</Badge>
                </div>
                {m.requiredInputs?.length > 0 && (
                  <div className="text-xs text-muted-foreground">
                    Required inputs: {m.requiredInputs.join(", ")}
                  </div>
                )}
              </CardContent>
            </Card>
          ))}
          {(models ?? []).length === 0 && (
            <div className="md:col-span-2">
              <EmptyPlaceholder
                icon={Boxes}
                title="No billing models found"
                body="The M01–M11 registry is seeded on startup. If this is empty, the seed has not run yet."
              />
            </div>
          )}
        </div>
      )}
    </BillingShell>
  );
}

// ---------------------------------------------------------------------------
// 2. Billing Roles (functional)
// ---------------------------------------------------------------------------

export function BillingRoles() {
  const { toast } = useToast();
  const [selectedUser, setSelectedUser] = useState<string>("");
  const [selectedRole, setSelectedRole] = useState<string>("");

  const { data: assignments, isLoading } = useQuery<BillingRoleAssignment[]>({
    queryKey: ["/api/admin/billing/roles"],
  });
  const { data: users } = useQuery<CrmUser[]>({
    queryKey: ["/api/crm/users"],
  });

  const assignMutation = useMutation({
    mutationFn: async () =>
      apiRequest("POST", "/api/admin/billing/roles", {
        userId: selectedUser,
        billingRole: selectedRole,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/billing/roles"] });
      setSelectedUser("");
      setSelectedRole("");
      toast({ title: "Billing role assigned" });
    },
    onError: () => toast({ title: "Failed to assign role", variant: "destructive" }),
  });

  const revokeMutation = useMutation({
    mutationFn: async (id: string) => apiRequest("DELETE", `/api/admin/billing/roles/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/billing/roles"] });
      toast({ title: "Billing role revoked" });
    },
    onError: () => toast({ title: "Failed to revoke role", variant: "destructive" }),
  });

  return (
    <BillingShell
      icon={ShieldCheck}
      title="Billing Roles"
      description="Assign billing capabilities (operations, finance, revenue assurance, engineering). Finance and Revenue Assurance drive the dual-approval separation of duties."
    >
      <Card className="mb-6">
        <CardHeader>
          <CardTitle className="text-base">Assign a billing role</CardTitle>
          <CardDescription>Owners and admins can grant billing capabilities to staff.</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="flex flex-col sm:flex-row gap-3">
            <Select value={selectedUser} onValueChange={setSelectedUser}>
              <SelectTrigger className="sm:w-72" data-testid="select-billing-user">
                <SelectValue placeholder="Select a user" />
              </SelectTrigger>
              <SelectContent>
                {(users ?? []).map((u) => (
                  <SelectItem key={u.id} value={u.id}>
                    {u.name ? `${u.name} — ${u.email}` : u.email}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select value={selectedRole} onValueChange={setSelectedRole}>
              <SelectTrigger className="sm:w-64" data-testid="select-billing-role">
                <SelectValue placeholder="Select a billing role" />
              </SelectTrigger>
              <SelectContent>
                {Object.entries(BILLING_ROLE_LABELS).map(([code, label]) => (
                  <SelectItem key={code} value={code}>
                    {label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button
              onClick={() => assignMutation.mutate()}
              disabled={!selectedUser || !selectedRole || assignMutation.isPending}
              data-testid="button-assign-billing-role"
            >
              <Plus className="h-4 w-4 mr-2" /> Assign
            </Button>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Current assignments</CardTitle>
        </CardHeader>
        <CardContent>
          {isLoading ? (
            <div className="space-y-2">
              {[...Array(3)].map((_, i) => (
                <Skeleton key={i} className="h-10 w-full" />
              ))}
            </div>
          ) : (assignments ?? []).length === 0 ? (
            <p className="text-muted-foreground text-sm py-6 text-center">
              No billing roles assigned yet.
            </p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>User</TableHead>
                  <TableHead>Platform role</TableHead>
                  <TableHead>Billing role</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {(assignments ?? []).map((a) => (
                  <TableRow key={a.id} data-testid={`row-assignment-${a.id}`}>
                    <TableCell>
                      <div className="font-medium">{a.userName ?? a.userEmail ?? a.userId}</div>
                      {a.userName && (
                        <div className="text-xs text-muted-foreground">{a.userEmail}</div>
                      )}
                    </TableCell>
                    <TableCell>
                      <Badge variant="outline">{a.userRole ?? "—"}</Badge>
                    </TableCell>
                    <TableCell>
                      <Badge>{BILLING_ROLE_LABELS[a.billingRole] ?? a.billingRole}</Badge>
                    </TableCell>
                    <TableCell className="text-right">
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => revokeMutation.mutate(a.id)}
                        disabled={revokeMutation.isPending}
                        data-testid={`button-revoke-${a.id}`}
                      >
                        <Trash2 className="h-4 w-4 text-destructive" />
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </BillingShell>
  );
}

// ---------------------------------------------------------------------------
// 3. Audit Trail (functional — reads the append-only audit table)
// ---------------------------------------------------------------------------

interface BillingAuditEvent {
  id: string;
  actorRole: string | null;
  eventType: string;
  entityType: string | null;
  entityId: string | null;
  createdAt: string;
}

export function BillingAuditTrail() {
  const { data: events, isLoading } = useQuery<BillingAuditEvent[]>({
    queryKey: ["/api/admin/billing/audit"],
  });

  return (
    <BillingShell
      icon={ScrollText}
      title="Billing Audit Trail"
      description="Append-only record of every privileged billing action: run triggers, overrides, approvals, and role changes."
    >
      <Card>
        <CardContent className="pt-6">
          {isLoading ? (
            <div className="space-y-2">
              {[...Array(4)].map((_, i) => (
                <Skeleton key={i} className="h-10 w-full" />
              ))}
            </div>
          ) : (events ?? []).length === 0 ? (
            <div className="text-center py-12">
              <ScrollText className="h-8 w-8 text-muted-foreground mx-auto mb-3" />
              <p className="text-muted-foreground text-sm">
                No billing audit events recorded yet.
              </p>
            </div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>When</TableHead>
                  <TableHead>Actor role</TableHead>
                  <TableHead>Event</TableHead>
                  <TableHead>Entity</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {(events ?? []).map((e) => (
                  <TableRow key={e.id} data-testid={`row-audit-${e.id}`}>
                    <TableCell className="text-xs text-muted-foreground whitespace-nowrap">
                      {new Date(e.createdAt).toLocaleString()}
                    </TableCell>
                    <TableCell>
                      <Badge variant="outline">{e.actorRole ?? "system"}</Badge>
                    </TableCell>
                    <TableCell className="font-mono text-xs">{e.eventType}</TableCell>
                    <TableCell className="text-xs text-muted-foreground">
                      {e.entityType ?? "—"}
                      {e.entityId ? ` · ${e.entityId.slice(0, 8)}` : ""}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </BillingShell>
  );
}

// ---------------------------------------------------------------------------
// 4-8. Placeholder screens (calculation engine ships in a later phase)
// ---------------------------------------------------------------------------

export function BillingRuns() {
  return (
    <BillingShell
      icon={PlayCircle}
      title="Billing Runs"
      description="Trigger, monitor, and recalculate monthly wholesale billing runs across all brands."
    >
      <EmptyPlaceholder
        icon={PlayCircle}
        title="No billing runs yet"
        body="Billing runs lock a usage snapshot, gate each brand for data readiness, then calculate draft invoices. The calculation engine ships in a later phase."
      />
    </BillingShell>
  );
}

// ---------------------------------------------------------------------------
// 5. Billing Specs (functional — create / version / submit / approve)
// ---------------------------------------------------------------------------

const EMPTY_COMPONENT: SpecComponent = { modelCode: "", label: "", notes: "", rateTableId: "" };

function SpecEditorDialog({
  open,
  onOpenChange,
  editing,
  brands,
  models,
  rateTables,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  editing: BillingSpecRow | null;
  brands: Brand[];
  models: BillingModel[];
  rateTables: RateTableRow[];
}) {
  const { toast } = useToast();
  const [name, setName] = useState(editing?.name ?? "");
  const [brandId, setBrandId] = useState(editing?.brandId ?? "");
  const [amendmentPolicy, setAmendmentPolicy] = useState(editing?.amendmentPolicy ?? "next_cycle");
  const [effectiveFrom, setEffectiveFrom] = useState(editing?.effectiveFrom ?? "");
  const [effectiveTo, setEffectiveTo] = useState(editing?.effectiveTo ?? "");
  const [components, setComponents] = useState<SpecComponent[]>(editing?.spec?.components ?? []);

  const saveMutation = useMutation({
    mutationFn: async () => {
      const body = {
        name,
        brandId: brandId || null,
        amendmentPolicy,
        effectiveFrom: effectiveFrom || null,
        effectiveTo: effectiveTo || null,
        spec: { components: components.filter((c) => c.modelCode && c.label) },
      };
      if (editing) return apiRequest("PATCH", `/api/admin/billing/specs/${editing.id}`, body);
      return apiRequest("POST", "/api/admin/billing/specs", body);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/billing/specs"] });
      onOpenChange(false);
      toast({ title: editing ? "Spec updated" : "Spec created" });
    },
    onError: () => toast({ title: "Failed to save spec", variant: "destructive" }),
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{editing ? `Edit spec — v${editing.version}` : "New billing spec"}</DialogTitle>
          <DialogDescription>
            Map a brand's contract terms to billing models. Drafts are editable; once approved, create a new version to amend.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-2">
            <Label>Spec name</Label>
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Acme Mobile — 2026 Wholesale"
              data-testid="input-spec-name"
            />
          </div>
          <div className="grid sm:grid-cols-2 gap-4">
            <div className="space-y-2">
              <Label>Brand</Label>
              <Select value={brandId} onValueChange={setBrandId}>
                <SelectTrigger data-testid="select-spec-brand">
                  <SelectValue placeholder="Select a brand" />
                </SelectTrigger>
                <SelectContent>
                  {brands.map((b) => (
                    <SelectItem key={b.id} value={b.id}>{b.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label>Amendment policy</Label>
              <Select value={amendmentPolicy} onValueChange={setAmendmentPolicy}>
                <SelectTrigger data-testid="select-spec-policy">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {Object.entries(AMENDMENT_POLICY_LABELS).map(([v, l]) => (
                    <SelectItem key={v} value={v}>{l}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label>Effective from</Label>
              <Input type="date" value={effectiveFrom} onChange={(e) => setEffectiveFrom(e.target.value)} data-testid="input-spec-from" />
            </div>
            <div className="space-y-2">
              <Label>Effective to</Label>
              <Input type="date" value={effectiveTo} onChange={(e) => setEffectiveTo(e.target.value)} data-testid="input-spec-to" />
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <Label>Components (model mapping)</Label>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setComponents((c) => [...c, { ...EMPTY_COMPONENT }])}
                data-testid="button-add-component"
              >
                <Plus className="h-4 w-4 mr-1" /> Add component
              </Button>
            </div>
            {components.length === 0 && (
              <p className="text-xs text-muted-foreground">No components yet. Add one to map a billing model to this spec.</p>
            )}
            {components.map((comp, idx) => (
              <div key={idx} className="grid sm:grid-cols-[140px_1fr_auto] gap-2 items-start border rounded-md p-3">
                <Select
                  value={comp.modelCode}
                  onValueChange={(v) => setComponents((cs) => cs.map((c, i) => i === idx ? { ...c, modelCode: v } : c))}
                >
                  <SelectTrigger data-testid={`select-component-model-${idx}`}>
                    <SelectValue placeholder="Model" />
                  </SelectTrigger>
                  <SelectContent>
                    {models.map((m) => (
                      <SelectItem key={m.code} value={m.code}>{m.code} — {m.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <div className="space-y-2">
                  <Input
                    value={comp.label}
                    onChange={(e) => setComponents((cs) => cs.map((c, i) => i === idx ? { ...c, label: e.target.value } : c))}
                    placeholder="Component label (e.g. Base subscription)"
                    data-testid={`input-component-label-${idx}`}
                  />
                  {(comp.modelCode === "M07" || comp.modelCode === "M08") && (
                    <Select
                      value={comp.rateTableId || "__none__"}
                      onValueChange={(v) => setComponents((cs) => cs.map((c, i) => i === idx ? { ...c, rateTableId: v === "__none__" ? "" : v } : c))}
                    >
                      <SelectTrigger data-testid={`select-component-rate-${idx}`}>
                        <SelectValue placeholder="Rate table" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="__none__">No rate table</SelectItem>
                        {rateTables.filter((rt) => rt.status === "active").map((rt) => (
                          <SelectItem key={rt.id} value={rt.id}>{rt.name} (v{rt.version})</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setComponents((cs) => cs.filter((_, i) => i !== idx))}
                  data-testid={`button-remove-component-${idx}`}
                >
                  <Trash2 className="h-4 w-4 text-destructive" />
                </Button>
              </div>
            ))}
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button
            onClick={() => saveMutation.mutate()}
            disabled={!name.trim() || saveMutation.isPending}
            data-testid="button-save-spec"
          >
            {editing ? "Save changes" : "Create spec"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function BillingSpecs() {
  const { toast } = useToast();
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<BillingSpecRow | null>(null);

  const { data: specs, isLoading } = useQuery<BillingSpecRow[]>({ queryKey: ["/api/admin/billing/specs"] });
  const { data: brands } = useQuery<Brand[]>({ queryKey: ["/api/admin/brands"] });
  const { data: models } = useQuery<BillingModel[]>({ queryKey: ["/api/admin/billing/models"] });
  const { data: rateTablesData } = useQuery<RateTableRow[]>({ queryKey: ["/api/admin/billing/rate-tables"] });
  const { data: me } = useQuery<{ isAdmin: boolean; canWrite: boolean }>({ queryKey: ["/api/admin/billing/me"] });
  const canWrite = me?.canWrite ?? false;

  const brandName = (id: string | null) => brands?.find((b) => b.id === id)?.name ?? "—";

  const action = useMutation({
    mutationFn: async ({ id, verb }: { id: string; verb: string }) =>
      apiRequest("POST", `/api/admin/billing/specs/${id}/${verb}`),
    onSuccess: (_d, vars) => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/billing/specs"] });
      toast({ title: `Spec ${vars.verb === "version" ? "versioned" : vars.verb + "ed"}` });
    },
    onError: (err: any) =>
      toast({ title: err?.message ?? "Action failed", variant: "destructive" }),
  });

  const openNew = () => { setEditing(null); setDialogOpen(true); };
  const openEdit = (s: BillingSpecRow) => { setEditing(s); setDialogOpen(true); };

  return (
    <BillingShell
      icon={FileSpreadsheet}
      title="Billing Specs"
      description="Per-brand canonical billing specs derived from wholesale contracts. Versioned; amendments create a new version."
    >
      {canWrite && (
        <div className="flex justify-end mb-4">
          <Button onClick={openNew} data-testid="button-new-spec">
            <Plus className="h-4 w-4 mr-2" /> New spec
          </Button>
        </div>
      )}

      <Card>
        <CardContent className="pt-6">
          {isLoading ? (
            <div className="space-y-2">
              {[...Array(3)].map((_, i) => <Skeleton key={i} className="h-12 w-full" />)}
            </div>
          ) : (specs ?? []).length === 0 ? (
            <div className="text-center py-12">
              <FileSpreadsheet className="h-8 w-8 text-muted-foreground mx-auto mb-3" />
              <p className="text-muted-foreground text-sm">No billing specs yet. Create one to get started.</p>
            </div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Spec</TableHead>
                  <TableHead>Brand</TableHead>
                  <TableHead>Ver</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Effective</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {(specs ?? []).map((s) => (
                  <TableRow key={s.id} data-testid={`row-spec-${s.id}`}>
                    <TableCell>
                      <div className="font-medium">{s.name}</div>
                      <div className="text-xs text-muted-foreground">
                        {(s.spec?.components?.length ?? 0)} component{(s.spec?.components?.length ?? 0) === 1 ? "" : "s"}
                        {s.parentSpecId ? " · amendment" : ""}
                      </div>
                    </TableCell>
                    <TableCell className="text-sm">{brandName(s.brandId)}</TableCell>
                    <TableCell><Badge variant="outline">v{s.version}</Badge></TableCell>
                    <TableCell>
                      <Badge variant={SPEC_STATUS_VARIANT[s.status] ?? "outline"}>
                        {s.status.replace("_", " ")}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-xs text-muted-foreground whitespace-nowrap">
                      {s.effectiveFrom ?? "—"}{s.effectiveTo ? ` → ${s.effectiveTo}` : ""}
                    </TableCell>
                    <TableCell className="text-right whitespace-nowrap">
                      {s.status === "draft" && canWrite && (
                        <>
                          <Button variant="ghost" size="sm" onClick={() => openEdit(s)} data-testid={`button-edit-spec-${s.id}`}>
                            <Pencil className="h-4 w-4" />
                          </Button>
                          <Button
                            variant="ghost" size="sm"
                            onClick={() => action.mutate({ id: s.id, verb: "submit" })}
                            disabled={action.isPending}
                            data-testid={`button-submit-spec-${s.id}`}
                          >
                            <Send className="h-4 w-4" />
                          </Button>
                        </>
                      )}
                      {s.status === "pending_review" && me?.isAdmin && (
                        <>
                          <Button
                            variant="ghost" size="sm"
                            onClick={() => action.mutate({ id: s.id, verb: "approve" })}
                            disabled={action.isPending}
                            data-testid={`button-approve-spec-${s.id}`}
                          >
                            <CheckCircle2 className="h-4 w-4 text-green-600" />
                          </Button>
                          <Button
                            variant="ghost" size="sm"
                            onClick={() => action.mutate({ id: s.id, verb: "reject" })}
                            disabled={action.isPending}
                            data-testid={`button-reject-spec-${s.id}`}
                          >
                            <XCircle className="h-4 w-4 text-destructive" />
                          </Button>
                        </>
                      )}
                      {(s.status === "approved" || s.status === "rejected") && canWrite && (
                        <Button
                          variant="ghost" size="sm"
                          onClick={() => action.mutate({ id: s.id, verb: "version" })}
                          disabled={action.isPending}
                          data-testid={`button-version-spec-${s.id}`}
                        >
                          <GitBranch className="h-4 w-4" />
                        </Button>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      {dialogOpen && (
        <SpecEditorDialog
          key={editing?.id ?? "new"}
          open={dialogOpen}
          onOpenChange={setDialogOpen}
          editing={editing}
          brands={brands ?? []}
          models={models ?? []}
          rateTables={rateTablesData ?? []}
        />
      )}
    </BillingShell>
  );
}

// ---------------------------------------------------------------------------
// 6. Rate Tables (functional — create / version / activate / archive)
// ---------------------------------------------------------------------------

const EMPTY_RATE: RateEntry = { key: "", description: "", rateCents: 0, unit: "minute" };

function RateTableEditorDialog({
  open,
  onOpenChange,
  editing,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  editing: RateTableRow | null;
}) {
  const { toast } = useToast();
  const [name, setName] = useState(editing?.name ?? "");
  const [tableType, setTableType] = useState(editing?.tableType ?? "zone");
  const [currency, setCurrency] = useState(editing?.currency ?? "USD");
  const [effectiveFrom, setEffectiveFrom] = useState(editing?.effectiveFrom ?? "");
  const [effectiveTo, setEffectiveTo] = useState(editing?.effectiveTo ?? "");
  const [rates, setRates] = useState<RateEntry[]>(editing?.rates ?? []);

  const saveMutation = useMutation({
    mutationFn: async () => {
      const body = {
        name,
        tableType,
        currency,
        effectiveFrom: effectiveFrom || null,
        effectiveTo: effectiveTo || null,
        rates: rates
          .filter((r) => r.key.trim())
          .map((r) => ({ ...r, rateCents: Math.round(Number(r.rateCents) || 0) })),
      };
      if (editing) return apiRequest("PATCH", `/api/admin/billing/rate-tables/${editing.id}`, body);
      return apiRequest("POST", "/api/admin/billing/rate-tables", body);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/billing/rate-tables"] });
      onOpenChange(false);
      toast({ title: editing ? "Rate table updated" : "Rate table created" });
    },
    onError: () => toast({ title: "Failed to save rate table", variant: "destructive" }),
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{editing ? `Edit rate table — v${editing.version}` : "New rate table"}</DialogTitle>
          <DialogDescription>
            Zone or country rates for international usage (M07 long-distance, M08 roaming). Rates are in minor units (cents).
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="grid sm:grid-cols-2 gap-4">
            <div className="space-y-2 sm:col-span-2">
              <Label>Name</Label>
              <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. 2026 EMEA Roaming Zones" data-testid="input-rate-name" />
            </div>
            <div className="space-y-2">
              <Label>Type</Label>
              <Select value={tableType} onValueChange={setTableType}>
                <SelectTrigger data-testid="select-rate-type"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="zone">Zone</SelectItem>
                  <SelectItem value="country">Country</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label>Currency</Label>
              <Input value={currency} onChange={(e) => setCurrency(e.target.value.toUpperCase().slice(0, 3))} data-testid="input-rate-currency" />
            </div>
            <div className="space-y-2">
              <Label>Effective from</Label>
              <Input type="date" value={effectiveFrom} onChange={(e) => setEffectiveFrom(e.target.value)} data-testid="input-rate-from" />
            </div>
            <div className="space-y-2">
              <Label>Effective to</Label>
              <Input type="date" value={effectiveTo} onChange={(e) => setEffectiveTo(e.target.value)} data-testid="input-rate-to" />
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <Label>Rates</Label>
              <Button type="button" variant="outline" size="sm" onClick={() => setRates((r) => [...r, { ...EMPTY_RATE }])} data-testid="button-add-rate">
                <Plus className="h-4 w-4 mr-1" /> Add rate
              </Button>
            </div>
            {rates.length === 0 && (
              <p className="text-xs text-muted-foreground">
                No rates yet. Add {tableType === "zone" ? "a zone (e.g. ZONE_1)" : "a country (e.g. MX)"} and its per-unit price.
              </p>
            )}
            {rates.length > 0 && (
              <div className="grid grid-cols-[1fr_1.4fr_100px_100px_auto] gap-2 text-xs text-muted-foreground px-1">
                <span>{tableType === "zone" ? "Zone key" : "Country"}</span>
                <span>Description</span>
                <span>Rate (¢)</span>
                <span>Unit</span>
                <span />
              </div>
            )}
            {rates.map((r, idx) => (
              <div key={idx} className="grid grid-cols-[1fr_1.4fr_100px_100px_auto] gap-2 items-center">
                <Input
                  value={r.key}
                  onChange={(e) => setRates((rs) => rs.map((x, i) => i === idx ? { ...x, key: e.target.value } : x))}
                  placeholder={tableType === "zone" ? "ZONE_1" : "MX"}
                  data-testid={`input-rate-key-${idx}`}
                />
                <Input
                  value={r.description ?? ""}
                  onChange={(e) => setRates((rs) => rs.map((x, i) => i === idx ? { ...x, description: e.target.value } : x))}
                  placeholder="Description"
                  data-testid={`input-rate-desc-${idx}`}
                />
                <Input
                  type="number"
                  value={r.rateCents}
                  onChange={(e) => setRates((rs) => rs.map((x, i) => i === idx ? { ...x, rateCents: Number(e.target.value) } : x))}
                  data-testid={`input-rate-cents-${idx}`}
                />
                <Input
                  value={r.unit ?? ""}
                  onChange={(e) => setRates((rs) => rs.map((x, i) => i === idx ? { ...x, unit: e.target.value } : x))}
                  placeholder="minute"
                  data-testid={`input-rate-unit-${idx}`}
                />
                <Button type="button" variant="ghost" size="sm" onClick={() => setRates((rs) => rs.filter((_, i) => i !== idx))} data-testid={`button-remove-rate-${idx}`}>
                  <Trash2 className="h-4 w-4 text-destructive" />
                </Button>
              </div>
            ))}
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={() => saveMutation.mutate()} disabled={!name.trim() || saveMutation.isPending} data-testid="button-save-rate">
            {editing ? "Save changes" : "Create rate table"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function BillingRateTables() {
  const { toast } = useToast();
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<RateTableRow | null>(null);

  const { data: tables, isLoading } = useQuery<RateTableRow[]>({ queryKey: ["/api/admin/billing/rate-tables"] });
  const { data: me } = useQuery<{ isAdmin: boolean; canWrite: boolean }>({ queryKey: ["/api/admin/billing/me"] });
  const canWrite = me?.canWrite ?? false;

  const action = useMutation({
    mutationFn: async ({ id, verb }: { id: string; verb: string }) =>
      apiRequest("POST", `/api/admin/billing/rate-tables/${id}/${verb}`),
    onSuccess: (_d, vars) => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/billing/rate-tables"] });
      toast({ title: `Rate table ${vars.verb === "version" ? "versioned" : vars.verb + "d"}` });
    },
    onError: (err: any) => toast({ title: err?.message ?? "Action failed", variant: "destructive" }),
  });

  const openNew = () => { setEditing(null); setDialogOpen(true); };
  const openEdit = (t: RateTableRow) => { setEditing(t); setDialogOpen(true); };

  return (
    <BillingShell
      icon={Globe}
      title="Rate Tables"
      description="Versioned international zone and country rate tables that power M07 (long-distance) and M08 (roaming)."
    >
      {canWrite && (
        <div className="flex justify-end mb-4">
          <Button onClick={openNew} data-testid="button-new-rate-table">
            <Plus className="h-4 w-4 mr-2" /> New rate table
          </Button>
        </div>
      )}

      <Card>
        <CardContent className="pt-6">
          {isLoading ? (
            <div className="space-y-2">
              {[...Array(3)].map((_, i) => <Skeleton key={i} className="h-12 w-full" />)}
            </div>
          ) : (tables ?? []).length === 0 ? (
            <div className="text-center py-12">
              <Globe className="h-8 w-8 text-muted-foreground mx-auto mb-3" />
              <p className="text-muted-foreground text-sm">No rate tables yet. Create one to price international usage.</p>
            </div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Name</TableHead>
                  <TableHead>Type</TableHead>
                  <TableHead>Currency</TableHead>
                  <TableHead>Rates</TableHead>
                  <TableHead>Ver</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {(tables ?? []).map((t) => (
                  <TableRow key={t.id} data-testid={`row-rate-table-${t.id}`}>
                    <TableCell className="font-medium">{t.name}</TableCell>
                    <TableCell><Badge variant="outline">{t.tableType}</Badge></TableCell>
                    <TableCell className="text-sm">{t.currency}</TableCell>
                    <TableCell className="text-sm text-muted-foreground">{t.rates?.length ?? 0}</TableCell>
                    <TableCell><Badge variant="outline">v{t.version}</Badge></TableCell>
                    <TableCell><Badge variant={RATE_STATUS_VARIANT[t.status] ?? "outline"}>{t.status}</Badge></TableCell>
                    <TableCell className="text-right whitespace-nowrap">
                      {t.status === "draft" && canWrite && (
                        <>
                          <Button variant="ghost" size="sm" onClick={() => openEdit(t)} data-testid={`button-edit-rate-${t.id}`}>
                            <Pencil className="h-4 w-4" />
                          </Button>
                          <Button
                            variant="ghost" size="sm"
                            onClick={() => action.mutate({ id: t.id, verb: "activate" })}
                            disabled={action.isPending}
                            data-testid={`button-activate-rate-${t.id}`}
                          >
                            <Power className="h-4 w-4 text-green-600" />
                          </Button>
                        </>
                      )}
                      {t.status === "active" && canWrite && (
                        <Button
                          variant="ghost" size="sm"
                          onClick={() => action.mutate({ id: t.id, verb: "version" })}
                          disabled={action.isPending}
                          data-testid={`button-version-rate-${t.id}`}
                        >
                          <GitBranch className="h-4 w-4" />
                        </Button>
                      )}
                      {t.status !== "archived" && canWrite && (
                        <Button
                          variant="ghost" size="sm"
                          onClick={() => action.mutate({ id: t.id, verb: "archive" })}
                          disabled={action.isPending}
                          data-testid={`button-archive-rate-${t.id}`}
                        >
                          <Archive className="h-4 w-4 text-muted-foreground" />
                        </Button>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      {dialogOpen && (
        <RateTableEditorDialog key={editing?.id ?? "new"} open={dialogOpen} onOpenChange={setDialogOpen} editing={editing} />
      )}
    </BillingShell>
  );
}

// ---------------------------------------------------------------------------
// Shared billing-invoice types + helpers (Task #444)
// ---------------------------------------------------------------------------

interface WholesaleInvoice {
  id: string;
  brandId: string | null;
  billingPeriod: string;
  status: string;
  currency: string;
  subtotalCents: number;
  adjustmentsCents: number;
  totalCents: number;
  invoiceNumber: string | null;
  committedAt: string | null;
  createdAt: string;
}

interface InvoiceLineItem {
  id: string;
  modelCode: string | null;
  description: string;
  quantity: string;
  unit: string | null;
  unitRateCents: number;
  subtotalCents: number;
}

interface AnomalyFlag {
  id: string;
  flagType: string;
  severity: string;
  metric: Record<string, any> | null;
  resolved: boolean;
}

interface Adjustment {
  id: string;
  adjustmentType: string;
  reasonCode: string;
  amountCents: number;
  note: string | null;
  requiresDualApproval: boolean;
  status: string;
  appliedByUserId: string | null;
  approvedByUserId: string | null;
}

interface ApprovalSide {
  decided: boolean;
  decision: "approved" | "rejected" | null;
  reason: string | null;
  hidden: boolean;
}

interface InvoiceDetail {
  invoice: WholesaleInvoice;
  lineItems: InvoiceLineItem[];
  anomalies: AnomalyFlag[];
  adjustments: Adjustment[];
  approvals: { finance: ApprovalSide; revAssurance: ApprovalSide };
  review: {
    derivedStatus: string;
    unresolvedAnomalyCount: number;
    pendingAdjustmentCount: number;
    bothApproved: boolean;
    anyRejected: boolean;
    canCommit: boolean;
  };
  viewer: {
    billingRoles: string[];
    isOwner: boolean;
    isAdmin: boolean;
    canActAsFinance: boolean;
    canActAsRevAssurance: boolean;
  };
  meta: { dualApprovalThresholdCents: number };
}

function fmtCents(cents: number, currency = "USD"): string {
  try {
    return new Intl.NumberFormat("en-US", { style: "currency", currency }).format(
      (cents ?? 0) / 100,
    );
  } catch {
    return `$${((cents ?? 0) / 100).toFixed(2)}`;
  }
}

const STATUS_VARIANT: Record<string, "default" | "secondary" | "outline" | "destructive"> = {
  DRAFT: "outline",
  IN_REVIEW: "secondary",
  APPROVED: "default",
  REJECTED: "destructive",
  COMMITTED: "default",
};

const ADJUSTMENT_TYPE_LABELS: Record<string, string> = {
  credit: "Credit",
  promotion: "Promotion",
  manual_override: "Manual Override",
};

function StatusBadge({ status }: { status: string }) {
  return <Badge variant={STATUS_VARIANT[status] ?? "outline"}>{status}</Badge>;
}

function InvoicePicker({
  invoices,
  isLoading,
  selectedId,
  onSelect,
}: {
  invoices: WholesaleInvoice[] | undefined;
  isLoading: boolean;
  selectedId: string | null;
  onSelect: (id: string) => void;
}) {
  if (isLoading) {
    return (
      <div className="space-y-2">
        {[...Array(3)].map((_, i) => (
          <Skeleton key={i} className="h-12 w-full" />
        ))}
      </div>
    );
  }
  if (!invoices || invoices.length === 0) {
    return (
      <p className="text-muted-foreground text-sm py-6 text-center">
        No invoices yet. Demo drafts are seeded on startup.
      </p>
    );
  }
  return (
    <div className="space-y-2">
      {invoices.map((inv) => (
        <button
          key={inv.id}
          onClick={() => onSelect(inv.id)}
          data-testid={`button-invoice-${inv.id}`}
          className={`w-full text-left rounded-lg border p-3 transition hover:bg-muted/60 ${
            selectedId === inv.id ? "border-indigo-400 bg-muted/50" : "border-border"
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="font-medium text-sm">{inv.invoiceNumber ?? inv.id.slice(0, 8)}</span>
            <StatusBadge status={inv.status} />
          </div>
          <div className="text-xs text-muted-foreground mt-1 flex items-center justify-between">
            <span>{inv.billingPeriod}</span>
            <span className="font-mono">{fmtCents(inv.totalCents, inv.currency)}</span>
          </div>
        </button>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------
// 7. Invoice Review (dual-approval queue)
// ---------------------------------------------------------------------------

export function BillingInvoiceReview() {
  const { toast } = useToast();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [financeReason, setFinanceReason] = useState("");
  const [revReason, setRevReason] = useState("");

  const { data: invoices, isLoading } = useQuery<WholesaleInvoice[]>({
    queryKey: ["/api/admin/billing/invoices"],
  });
  const { data: detail, isLoading: detailLoading } = useQuery<InvoiceDetail>({
    queryKey: ["/api/admin/billing/invoices", selectedId],
    enabled: !!selectedId,
  });

  function refresh() {
    queryClient.invalidateQueries({ queryKey: ["/api/admin/billing/invoices"] });
    if (selectedId)
      queryClient.invalidateQueries({ queryKey: ["/api/admin/billing/invoices", selectedId] });
  }

  const approveMutation = useMutation({
    mutationFn: async (vars: {
      reviewerRole: "finance" | "rev_assurance";
      decision: "approved" | "rejected";
      reason: string;
    }) =>
      apiRequest("POST", `/api/admin/billing/invoices/${selectedId}/approvals`, {
        reviewerRole: vars.reviewerRole,
        decision: vars.decision,
        reason: vars.reason || undefined,
      }),
    onSuccess: () => {
      refresh();
      setFinanceReason("");
      setRevReason("");
      toast({ title: "Decision recorded" });
    },
    onError: (e: any) =>
      toast({ title: "Could not record decision", description: e?.message, variant: "destructive" }),
  });

  const resolveMutation = useMutation({
    mutationFn: async (flagId: string) =>
      apiRequest("POST", `/api/admin/billing/invoices/${selectedId}/anomalies/${flagId}/resolve`),
    onSuccess: () => {
      refresh();
      toast({ title: "Anomaly cleared" });
    },
    onError: (e: any) =>
      toast({ title: "Could not clear anomaly", description: e?.message, variant: "destructive" }),
  });

  const commitMutation = useMutation({
    mutationFn: async () => apiRequest("POST", `/api/admin/billing/invoices/${selectedId}/commit`),
    onSuccess: () => {
      refresh();
      toast({ title: "Invoice committed" });
    },
    onError: (e: any) =>
      toast({ title: "Could not commit invoice", description: e?.message, variant: "destructive" }),
  });

  function renderApprovalSide(
    role: "finance" | "rev_assurance",
    label: string,
    side: ApprovalSide,
    canAct: boolean,
    reason: string,
    setReason: (v: string) => void,
  ) {
    const committed = detail?.invoice.committedAt;
    return (
      <div className="rounded-lg border p-4 space-y-3" data-testid={`approval-${role}`}>
        <div className="flex items-center justify-between">
          <span className="font-medium text-sm">{label}</span>
          {side.hidden ? (
            <Badge variant="outline" className="gap-1">
              <EyeOff className="h-3 w-3" /> Hidden
            </Badge>
          ) : side.decision === "approved" ? (
            <Badge className="gap-1 bg-emerald-600 hover:bg-emerald-600">
              <CheckCircle2 className="h-3 w-3" /> Approved
            </Badge>
          ) : side.decision === "rejected" ? (
            <Badge variant="destructive" className="gap-1">
              <XCircle className="h-3 w-3" /> Rejected
            </Badge>
          ) : (
            <Badge variant="secondary" className="gap-1">
              <Clock className="h-3 w-3" /> Pending
            </Badge>
          )}
        </div>
        {side.hidden && (
          <p className="text-xs text-muted-foreground">
            Blind review — this side has submitted, but its decision stays hidden until you record yours.
          </p>
        )}
        {!side.hidden && side.reason && (
          <p className="text-xs text-muted-foreground italic">"{side.reason}"</p>
        )}
        {canAct && !committed ? (
          <div className="space-y-2">
            <Textarea
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Optional note (required context for rejections)"
              className="text-sm min-h-[60px]"
              data-testid={`textarea-reason-${role}`}
            />
            <div className="flex gap-2">
              <Button
                size="sm"
                onClick={() =>
                  approveMutation.mutate({ reviewerRole: role, decision: "approved", reason })
                }
                disabled={approveMutation.isPending}
                data-testid={`button-approve-${role}`}
              >
                <CheckCircle2 className="h-4 w-4 mr-1" /> Approve
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() =>
                  approveMutation.mutate({ reviewerRole: role, decision: "rejected", reason })
                }
                disabled={approveMutation.isPending}
                data-testid={`button-reject-${role}`}
              >
                <XCircle className="h-4 w-4 mr-1" /> Reject
              </Button>
            </div>
          </div>
        ) : !canAct ? (
          <p className="text-xs text-muted-foreground">
            {detail?.viewer.isAdmin
              ? `Administrative view — only a ${label} role holder can record this decision.`
              : `You don't hold the ${label} role.`}
          </p>
        ) : null}
      </div>
    );
  }

  return (
    <BillingShell
      icon={Receipt}
      title="Invoice Review"
      description="Dual-approval review queue: Revenue Assurance and Finance approve in parallel before an invoice is committed."
    >
      <div className="grid gap-6 md:grid-cols-[320px_1fr]">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Invoices</CardTitle>
            <CardDescription>Select an invoice to review.</CardDescription>
          </CardHeader>
          <CardContent>
            <InvoicePicker
              invoices={invoices}
              isLoading={isLoading}
              selectedId={selectedId}
              onSelect={setSelectedId}
            />
          </CardContent>
        </Card>

        <div className="space-y-6">
          {!selectedId ? (
            <EmptyPlaceholder
              icon={Receipt}
              title="Select an invoice"
              body="Pick an invoice from the list to see its line items, anomaly flags, and the Finance / Revenue Assurance review panel."
            />
          ) : detailLoading || !detail ? (
            <div className="space-y-3">
              {[...Array(4)].map((_, i) => (
                <Skeleton key={i} className="h-20 w-full" />
              ))}
            </div>
          ) : (
            <>
              <Card>
                <CardHeader>
                  <div className="flex items-center justify-between">
                    <CardTitle className="text-base flex items-center gap-2">
                      {detail.invoice.invoiceNumber ?? detail.invoice.id.slice(0, 8)}
                      <StatusBadge status={detail.review.derivedStatus} />
                    </CardTitle>
                    {detail.invoice.committedAt && (
                      <Badge variant="outline" className="gap-1">
                        <Lock className="h-3 w-3" /> Committed
                      </Badge>
                    )}
                  </div>
                  <CardDescription>
                    Period {detail.invoice.billingPeriod} · Subtotal{" "}
                    {fmtCents(detail.invoice.subtotalCents, detail.invoice.currency)} · Adjustments{" "}
                    {fmtCents(detail.invoice.adjustmentsCents, detail.invoice.currency)} · Total{" "}
                    <span className="font-semibold">
                      {fmtCents(detail.invoice.totalCents, detail.invoice.currency)}
                    </span>
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Model</TableHead>
                        <TableHead>Description</TableHead>
                        <TableHead className="text-right">Qty</TableHead>
                        <TableHead className="text-right">Rate</TableHead>
                        <TableHead className="text-right">Subtotal</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {detail.lineItems.map((li) => (
                        <TableRow key={li.id}>
                          <TableCell>
                            <Badge variant="secondary">{li.modelCode ?? "—"}</Badge>
                          </TableCell>
                          <TableCell className="text-sm">{li.description}</TableCell>
                          <TableCell className="text-right text-sm">
                            {parseFloat(li.quantity).toLocaleString()} {li.unit}
                          </TableCell>
                          <TableCell className="text-right text-sm font-mono">
                            {fmtCents(li.unitRateCents, detail.invoice.currency)}
                          </TableCell>
                          <TableCell className="text-right text-sm font-mono">
                            {fmtCents(li.subtotalCents, detail.invoice.currency)}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </CardContent>
              </Card>

              {detail.anomalies.length > 0 && (
                <Card>
                  <CardHeader>
                    <CardTitle className="text-base flex items-center gap-2">
                      <AlertTriangle className="h-4 w-4 text-amber-500" /> Anomaly Flags
                    </CardTitle>
                    <CardDescription>
                      All flags must be cleared before this invoice can be approved.
                    </CardDescription>
                  </CardHeader>
                  <CardContent className="space-y-2">
                    {detail.anomalies.map((a) => (
                      <div
                        key={a.id}
                        className="flex items-center justify-between rounded-lg border p-3"
                        data-testid={`anomaly-${a.id}`}
                      >
                        <div>
                          <div className="flex items-center gap-2">
                            <span className="font-medium text-sm">{a.flagType}</span>
                            <Badge
                              variant={a.severity === "critical" ? "destructive" : "outline"}
                            >
                              {a.severity}
                            </Badge>
                            {a.resolved && (
                              <Badge className="gap-1 bg-emerald-600 hover:bg-emerald-600">
                                <CheckCircle2 className="h-3 w-3" /> Cleared
                              </Badge>
                            )}
                          </div>
                          {a.metric && (
                            <p className="text-xs text-muted-foreground mt-1 font-mono">
                              {JSON.stringify(a.metric)}
                            </p>
                          )}
                        </div>
                        {!a.resolved && !detail.invoice.committedAt && (
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => resolveMutation.mutate(a.id)}
                            disabled={resolveMutation.isPending}
                            data-testid={`button-resolve-${a.id}`}
                          >
                            Clear flag
                          </Button>
                        )}
                      </div>
                    ))}
                  </CardContent>
                </Card>
              )}

              <Card>
                <CardHeader>
                  <CardTitle className="text-base flex items-center gap-2">
                    <ShieldCheck className="h-4 w-4" /> Dual Approval
                  </CardTitle>
                  <CardDescription>
                    Finance and Revenue Assurance review independently. Both must approve before commit.
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-4">
                  {detail.review.unresolvedAnomalyCount > 0 && (
                    <div className="flex items-center gap-2 rounded-lg border border-amber-300 bg-amber-50 dark:bg-amber-950/30 p-3 text-sm text-amber-800 dark:text-amber-300">
                      <AlertTriangle className="h-4 w-4 shrink-0" />
                      Clear {detail.review.unresolvedAnomalyCount} anomaly flag(s) before approving.
                    </div>
                  )}
                  <div className="grid gap-4 sm:grid-cols-2">
                    {renderApprovalSide(
                      "rev_assurance",
                      "Revenue Assurance",
                      detail.approvals.revAssurance,
                      detail.viewer.canActAsRevAssurance,
                      revReason,
                      setRevReason,
                    )}
                    {renderApprovalSide(
                      "finance",
                      "Finance",
                      detail.approvals.finance,
                      detail.viewer.canActAsFinance,
                      financeReason,
                      setFinanceReason,
                    )}
                  </div>
                  <div className="flex items-center justify-between pt-2 border-t">
                    <p className="text-sm text-muted-foreground">
                      {detail.invoice.committedAt
                        ? "This invoice is committed and immutable."
                        : detail.review.canCommit
                          ? "Both sides approved — ready to commit."
                          : "Awaiting both approvals and a clean anomaly slate."}
                    </p>
                    <Button
                      onClick={() => commitMutation.mutate()}
                      disabled={!detail.review.canCommit || commitMutation.isPending}
                      data-testid="button-commit-invoice"
                    >
                      <Lock className="h-4 w-4 mr-2" /> Commit invoice
                    </Button>
                  </div>
                </CardContent>
              </Card>
            </>
          )}
        </div>
      </div>
    </BillingShell>
  );
}

// ---------------------------------------------------------------------------
// 8. Override Console (credits / promotions / manual adjustments)
// ---------------------------------------------------------------------------

export function BillingOverrideConsole() {
  const { toast } = useToast();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [adjType, setAdjType] = useState("credit");
  const [reasonCode, setReasonCode] = useState("");
  const [amount, setAmount] = useState("");
  const [note, setNote] = useState("");

  const { data: invoices, isLoading } = useQuery<WholesaleInvoice[]>({
    queryKey: ["/api/admin/billing/invoices"],
  });
  const { data: detail, isLoading: detailLoading } = useQuery<InvoiceDetail>({
    queryKey: ["/api/admin/billing/invoices", selectedId],
    enabled: !!selectedId,
  });

  function refresh() {
    queryClient.invalidateQueries({ queryKey: ["/api/admin/billing/invoices"] });
    if (selectedId)
      queryClient.invalidateQueries({ queryKey: ["/api/admin/billing/invoices", selectedId] });
  }

  const applyMutation = useMutation({
    mutationFn: async () => {
      const dollars = parseFloat(amount);
      if (isNaN(dollars) || dollars === 0) throw new Error("Enter a non-zero amount");
      return apiRequest("POST", `/api/admin/billing/invoices/${selectedId}/adjustments`, {
        adjustmentType: adjType,
        reasonCode,
        amountCents: Math.round(dollars * 100),
        note: note || undefined,
      });
    },
    onSuccess: async (res: any) => {
      refresh();
      setReasonCode("");
      setAmount("");
      setNote("");
      const body = await res.json().catch(() => ({}));
      toast({
        title: body?.pending ? "Adjustment proposed (needs second approver)" : "Adjustment applied",
      });
    },
    onError: (e: any) =>
      toast({ title: "Could not apply adjustment", description: e?.message, variant: "destructive" }),
  });

  const decideMutation = useMutation({
    mutationFn: async (vars: { id: string; decision: "approved" | "rejected" }) =>
      apiRequest("POST", `/api/admin/billing/adjustments/${vars.id}/decision`, {
        decision: vars.decision,
      }),
    onSuccess: () => {
      refresh();
      toast({ title: "Adjustment decision recorded" });
    },
    onError: (e: any) =>
      toast({ title: "Could not record decision", description: e?.message, variant: "destructive" }),
  });

  const thresholdDollars = detail
    ? (detail.meta.dualApprovalThresholdCents / 100).toLocaleString("en-US", {
        style: "currency",
        currency: "USD",
      })
    : "$500.00";

  const committed = !!detail?.invoice.committedAt;

  return (
    <BillingShell
      icon={Layers}
      title="Override Console"
      description="Apply credits, promotions, and manual adjustments to invoices. High-value adjustments require dual approval."
    >
      <div className="grid gap-6 md:grid-cols-[320px_1fr]">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Invoices</CardTitle>
            <CardDescription>Select an invoice to adjust.</CardDescription>
          </CardHeader>
          <CardContent>
            <InvoicePicker
              invoices={invoices}
              isLoading={isLoading}
              selectedId={selectedId}
              onSelect={setSelectedId}
            />
          </CardContent>
        </Card>

        <div className="space-y-6">
          {!selectedId ? (
            <EmptyPlaceholder
              icon={Layers}
              title="Select an invoice"
              body="Pick an invoice to apply a credit, promotion, or manual override. Adjustments at or above the threshold need a second approver."
            />
          ) : detailLoading || !detail ? (
            <div className="space-y-3">
              {[...Array(3)].map((_, i) => (
                <Skeleton key={i} className="h-20 w-full" />
              ))}
            </div>
          ) : (
            <>
              <Card>
                <CardHeader>
                  <CardTitle className="text-base flex items-center gap-2">
                    New adjustment
                    {committed && (
                      <Badge variant="outline" className="gap-1">
                        <Lock className="h-3 w-3" /> Committed
                      </Badge>
                    )}
                  </CardTitle>
                  <CardDescription>
                    Negative amounts are credits. Adjustments of {thresholdDollars} or more require a
                    second, distinct approver.
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-3">
                  {committed ? (
                    <p className="text-sm text-muted-foreground">
                      Committed invoices are immutable. Issue a credit memo on a new invoice instead.
                    </p>
                  ) : (
                    <>
                      <div className="grid gap-3 sm:grid-cols-2">
                        <div>
                          <label className="text-xs font-medium text-muted-foreground">Type</label>
                          <Select value={adjType} onValueChange={setAdjType}>
                            <SelectTrigger data-testid="select-adjustment-type">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              {Object.entries(ADJUSTMENT_TYPE_LABELS).map(([code, label]) => (
                                <SelectItem key={code} value={code}>
                                  {label}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>
                        <div>
                          <label className="text-xs font-medium text-muted-foreground">
                            Amount (USD, negative = credit)
                          </label>
                          <Input
                            type="number"
                            step="0.01"
                            value={amount}
                            onChange={(e) => setAmount(e.target.value)}
                            placeholder="-250.00"
                            data-testid="input-adjustment-amount"
                          />
                        </div>
                      </div>
                      <div>
                        <label className="text-xs font-medium text-muted-foreground">Reason code</label>
                        <Input
                          value={reasonCode}
                          onChange={(e) => setReasonCode(e.target.value)}
                          placeholder="e.g. SLA_CREDIT, PROMO_Q2, BILLING_CORRECTION"
                          data-testid="input-reason-code"
                        />
                      </div>
                      <div>
                        <label className="text-xs font-medium text-muted-foreground">Note (optional)</label>
                        <Textarea
                          value={note}
                          onChange={(e) => setNote(e.target.value)}
                          placeholder="Context for this adjustment"
                          className="min-h-[60px]"
                          data-testid="textarea-adjustment-note"
                        />
                      </div>
                      {amount && Math.abs(parseFloat(amount) * 100) >= detail.meta.dualApprovalThresholdCents && (
                        <p className="text-xs text-amber-700 dark:text-amber-400 flex items-center gap-1">
                          <AlertTriangle className="h-3 w-3" /> This amount needs a second approver.
                        </p>
                      )}
                      <Button
                        onClick={() => applyMutation.mutate()}
                        disabled={!reasonCode || !amount || applyMutation.isPending}
                        data-testid="button-apply-adjustment"
                      >
                        <Plus className="h-4 w-4 mr-2" /> Apply adjustment
                      </Button>
                    </>
                  )}
                </CardContent>
              </Card>

              <Card>
                <CardHeader>
                  <CardTitle className="text-base">Adjustments</CardTitle>
                  <CardDescription>
                    Adjustments total{" "}
                    {fmtCents(detail.invoice.adjustmentsCents, detail.invoice.currency)} ·
                    New total {fmtCents(detail.invoice.totalCents, detail.invoice.currency)}
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  {detail.adjustments.length === 0 ? (
                    <p className="text-muted-foreground text-sm py-6 text-center">
                      No adjustments on this invoice yet.
                    </p>
                  ) : (
                    <div className="space-y-2">
                      {detail.adjustments.map((adj) => (
                        <div
                          key={adj.id}
                          className="flex items-center justify-between rounded-lg border p-3"
                          data-testid={`adjustment-${adj.id}`}
                        >
                          <div>
                            <div className="flex items-center gap-2">
                              <Badge variant="secondary">
                                {ADJUSTMENT_TYPE_LABELS[adj.adjustmentType] ?? adj.adjustmentType}
                              </Badge>
                              <span className="font-mono text-sm">
                                {fmtCents(adj.amountCents, detail.invoice.currency)}
                              </span>
                              {adj.status === "applied" ? (
                                <Badge className="gap-1 bg-emerald-600 hover:bg-emerald-600">
                                  <CheckCircle2 className="h-3 w-3" /> Applied
                                </Badge>
                              ) : adj.status === "pending" ? (
                                <Badge variant="secondary" className="gap-1">
                                  <Clock className="h-3 w-3" /> Pending approval
                                </Badge>
                              ) : (
                                <Badge variant="destructive" className="gap-1">
                                  <XCircle className="h-3 w-3" /> Rejected
                                </Badge>
                              )}
                            </div>
                            <p className="text-xs text-muted-foreground mt-1">
                              {adj.reasonCode}
                              {adj.note ? ` — ${adj.note}` : ""}
                            </p>
                          </div>
                          {adj.status === "pending" && !committed && (
                            <div className="flex gap-2">
                              <Button
                                size="sm"
                                onClick={() => decideMutation.mutate({ id: adj.id, decision: "approved" })}
                                disabled={decideMutation.isPending}
                                data-testid={`button-approve-adjustment-${adj.id}`}
                              >
                                Approve
                              </Button>
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() => decideMutation.mutate({ id: adj.id, decision: "rejected" })}
                                disabled={decideMutation.isPending}
                                data-testid={`button-reject-adjustment-${adj.id}`}
                              >
                                Reject
                              </Button>
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </CardContent>
              </Card>
            </>
          )}
        </div>
      </div>
    </BillingShell>
  );
}
