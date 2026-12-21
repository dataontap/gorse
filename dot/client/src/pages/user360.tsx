// Task #545: Unified "User 360" page.
//
// One page, three entry points: WNOC drill-down and agent-CRM drill-down
// (staff mode, /staff/user360/:userId, CPNI-gated identifiers) and the
// subscriber's own portal self-view (/me/user360). The payload comes from
// /api/user360/* and both modes render the same sections: identity/plan,
// roaming vs non-roaming usage with country breakdown, data labels, real-time
// cost & tax, and a role-scoped settings section.
import { useState, useEffect } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Link, useRoute } from "wouter";
import {
  User as UserIcon,
  Globe,
  PieChart,
  Receipt,
  Settings,
  Lock,
  ShieldAlert,
  ShieldCheck,
  ArrowLeft,
  Save,
  Loader2,
  Plane,
  Home as HomeIcon,
  SlidersHorizontal,
  Shield,
  Gauge,
  Wallet,
  Accessibility,
  Handshake,
  Gift,
  Stethoscope,
  Check,
} from "lucide-react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { CONSENT_CATEGORIES } from "@shared/consent-categories";
import { SubscriberLayout } from "@/components/SubscriberLayout";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Progress } from "@/components/ui/progress";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { useLanguage } from "@/components/LanguageProvider";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { Network360ObservabilityCard } from "@/components/my-network360";
import { MyNetworkAgentChat } from "@/components/scoped-agents";

interface CountryBucket {
  country: string;
  dataGb: number;
  voiceMin: number;
  sms: number;
  records: number;
}
interface UsageSide {
  dataGb: number;
  voiceMin: number;
  sms: number;
  records: number;
  countries: CountryBucket[];
}
interface User360 {
  user: {
    id: string;
    email: string;
    name: string | null;
    firstName: string | null;
    lastName: string | null;
    role: string;
    enabled: boolean;
    phone: string | null;
    iccid: string | null;
    lineId: string | null;
    lineStatus: string | null;
    lineCountry: string | null;
    lastSeenAt: string | null;
  };
  sensitiveRevealed: boolean;
  profile: { phone?: string | null; secondaryEmail?: string | null; company?: string | null; jobTitle?: string | null } | null;
  preferences: {
    emailNotifications?: boolean | null;
    pushNotifications?: boolean | null;
    usageAlerts?: boolean | null;
    language?: string | null;
  } | null;
  subscription: {
    id: number;
    status: string;
    planId: string;
    planName: string | null;
    planPrice: string | null;
    currency: string | null;
    billingCycleStart: string | null;
    billingCycleEnd: string | null;
  } | null;
  usage: {
    totals: { dataGb: number; voiceMin: number; sms: number; records: number };
    roaming: UsageSide;
    nonRoaming: UsageSide;
    remaining: {
      data?: { used: number; limit: number; unit: string; unlimited: boolean };
    } | null;
  };
  dataLabels: { label: string; dataGb: number; percent: number }[];
  cost: {
    planPriceMonthly: number;
    currency: string;
    taxState: string | null;
    tax: {
      totalCommunicationTax: number;
      effectiveTaxRate: number;
      taxDetails: { name: string; amount: number; type: string }[];
    } | null;
    roamingDataGb: number;
    roamingRatePerGb: number;
    roamingEstimate: number;
    estimatedTotal: number;
  } | null;
  viewer: "self" | "staff";
  cpniAck?: boolean;
}

function money(n: number, currency = "USD") {
  return new Intl.NumberFormat("en-US", { style: "currency", currency }).format(n);
}

function displayName(u: User360["user"]) {
  return u.name || [u.firstName, u.lastName].filter(Boolean).join(" ") || u.email;
}

// ---------------------------------------------------------------------------
// Sections
// ---------------------------------------------------------------------------

function IdentityCard({ data, onReveal }: { data: User360; onReveal?: () => void }) {
  const { t } = useLanguage();
  const u = data.user;
  const sub = data.subscription;
  return (
    <Card data-testid="card-u360-identity">
      <CardHeader>
        <div className="flex items-start justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-2">
            <UserIcon className="h-5 w-5 text-muted-foreground" />
            <div>
              <CardTitle className="text-lg" data-testid="text-u360-name">{displayName(u)}</CardTitle>
              <CardDescription>{u.email}</CardDescription>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <Badge variant={u.enabled ? "default" : "destructive"} className="capitalize">{u.role}</Badge>
            {sub && <Badge variant="outline" className="capitalize">{sub.status}</Badge>}
          </div>
        </div>
      </CardHeader>
      <CardContent className="grid grid-cols-2 md:grid-cols-4 gap-3 text-sm">
        <div>
          <div className="text-[10px] uppercase tracking-wide text-muted-foreground">{t("u360.plan")}</div>
          <div>{sub?.planName ?? "—"}</div>
        </div>
        <div>
          <div className="text-[10px] uppercase tracking-wide text-muted-foreground">{t("u360.phone")}</div>
          <div className="font-mono text-xs">{u.phone ?? "—"}</div>
        </div>
        <div>
          <div className="text-[10px] uppercase tracking-wide text-muted-foreground">ICCID</div>
          <div className="font-mono text-xs break-all">{u.iccid ?? "—"}</div>
        </div>
        <div>
          <div className="text-[10px] uppercase tracking-wide text-muted-foreground">{t("u360.lineStatus")}</div>
          <div className="capitalize">{u.lineStatus ?? "—"}{u.lineCountry ? ` · ${u.lineCountry}` : ""}</div>
        </div>
        {data.viewer === "staff" && !data.sensitiveRevealed && (
          <div className="col-span-2 md:col-span-4 flex items-center gap-2 text-xs text-muted-foreground border rounded-md p-2">
            <ShieldAlert className="h-4 w-4 text-amber-500" />
            <span>Line identifiers are masked until you acknowledge CPNI access.</span>
            {onReveal && (
              <Button size="sm" variant="outline" className="ml-auto" onClick={onReveal} data-testid="button-u360-cpni">
                Acknowledge CPNI
              </Button>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function UsageRow({ b }: { b: CountryBucket }) {
  return (
    <div className="flex items-center justify-between text-sm border rounded-md p-2" data-testid={`row-u360-country-${b.country}`}>
      <span className="font-medium">{b.country}</span>
      <span className="text-muted-foreground text-xs">
        {b.dataGb.toFixed(2)} GB · {b.voiceMin} min · {b.sms} SMS
      </span>
    </div>
  );
}

function UsageCard({ data }: { data: User360 }) {
  const { t } = useLanguage();
  const u = data.usage;
  const roamPct = u.totals.dataGb > 0 ? (u.roaming.dataGb / u.totals.dataGb) * 100 : 0;
  return (
    <Card data-testid="card-u360-usage">
      <CardHeader>
        <div className="flex items-center gap-2">
          <Globe className="h-5 w-5 text-muted-foreground" />
          <CardTitle>{t("u360.usageTitle")}</CardTitle>
        </div>
        <CardDescription>{t("u360.usageDesc")}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-sm">
            <span className="font-medium">{t("u360.roamingShare")}</span>
            <span className="text-muted-foreground">
              {u.roaming.dataGb.toFixed(2)} / {u.totals.dataGb.toFixed(2)} GB ({roamPct.toFixed(0)}%)
            </span>
          </div>
          <Progress value={roamPct} className="h-2" />
        </div>
        <Tabs defaultValue="nonRoaming">
          <TabsList>
            <TabsTrigger value="nonRoaming" data-testid="tab-u360-home">
              <HomeIcon className="h-3.5 w-3.5 mr-1.5" />
              {t("u360.nonRoaming")} ({u.nonRoaming.dataGb.toFixed(2)} GB)
            </TabsTrigger>
            <TabsTrigger value="roaming" data-testid="tab-u360-roaming">
              <Plane className="h-3.5 w-3.5 mr-1.5" />
              {t("u360.roaming")} ({u.roaming.dataGb.toFixed(2)} GB)
            </TabsTrigger>
          </TabsList>
          <TabsContent value="nonRoaming" className="mt-3 space-y-2">
            {u.nonRoaming.countries.map((c) => <UsageRow key={c.country} b={c} />)}
          </TabsContent>
          <TabsContent value="roaming" className="mt-3 space-y-2">
            {u.roaming.countries.length === 0 ? (
              <p className="text-sm text-muted-foreground py-4 text-center">{t("u360.noRoaming")}</p>
            ) : (
              u.roaming.countries.map((c) => <UsageRow key={c.country} b={c} />)
            )}
          </TabsContent>
        </Tabs>
      </CardContent>
    </Card>
  );
}

const LABEL_COLORS = ["bg-blue-500", "bg-violet-500", "bg-emerald-500", "bg-amber-500", "bg-rose-500", "bg-slate-500"];

function LabelsCard({ data }: { data: User360 }) {
  const { t } = useLanguage();
  return (
    <Card data-testid="card-u360-labels">
      <CardHeader>
        <div className="flex items-center gap-2">
          <PieChart className="h-5 w-5 text-muted-foreground" />
          <CardTitle>{t("u360.labelsTitle")}</CardTitle>
        </div>
        <CardDescription>{t("u360.labelsDesc")}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {data.dataLabels.length === 0 ? (
          <p className="text-sm text-muted-foreground py-4 text-center">{t("u360.noLabels")}</p>
        ) : (
          <>
            <div className="flex h-3 w-full overflow-hidden rounded-full">
              {data.dataLabels.map((l, i) => (
                <div
                  key={l.label}
                  className={LABEL_COLORS[i % LABEL_COLORS.length]}
                  style={{ width: `${Math.max(l.percent, 2)}%` }}
                  title={`${l.label}: ${l.percent}%`}
                />
              ))}
            </div>
            <div className="grid sm:grid-cols-2 gap-2">
              {data.dataLabels.map((l, i) => (
                <div key={l.label} className="flex items-center gap-2 text-sm" data-testid={`row-u360-label-${l.label}`}>
                  <span className={`h-2.5 w-2.5 rounded-full ${LABEL_COLORS[i % LABEL_COLORS.length]}`} />
                  <span className="font-medium">{l.label}</span>
                  <span className="text-muted-foreground text-xs ml-auto">
                    {l.dataGb.toFixed(2)} GB · {l.percent}%
                  </span>
                </div>
              ))}
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}

function CostCard({ data }: { data: User360 }) {
  const { t } = useLanguage();
  const c = data.cost;
  if (!c) {
    return (
      <Card data-testid="card-u360-cost">
        <CardHeader>
          <div className="flex items-center gap-2">
            <Receipt className="h-5 w-5 text-muted-foreground" />
            <CardTitle>{t("u360.costTitle")}</CardTitle>
          </div>
        </CardHeader>
        <CardContent>
          <p className="text-sm text-muted-foreground py-4 text-center">{t("u360.noSub")}</p>
        </CardContent>
      </Card>
    );
  }
  return (
    <Card data-testid="card-u360-cost">
      <CardHeader>
        <div className="flex items-center gap-2">
          <Receipt className="h-5 w-5 text-muted-foreground" />
          <CardTitle>{t("u360.costTitle")}</CardTitle>
        </div>
        <CardDescription>
          {t("u360.costDesc")}{c.taxState ? ` · ${c.taxState}` : ""}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <div className="flex items-center justify-between">
          <span>{t("u360.planPrice")}</span>
          <span className="font-medium" data-testid="text-u360-plan-price">{money(c.planPriceMonthly, c.currency)}</span>
        </div>
        <div className="flex items-center justify-between">
          <span>
            {t("u360.taxes")}
            {c.tax ? <span className="text-xs text-muted-foreground ml-1">({c.tax.effectiveTaxRate.toFixed(1)}%)</span> : null}
          </span>
          <span className="font-medium" data-testid="text-u360-taxes">{money(c.tax?.totalCommunicationTax ?? 0, c.currency)}</span>
        </div>
        <div className="flex items-center justify-between">
          <span>
            {t("u360.roamingCharges")}
            <span className="text-xs text-muted-foreground ml-1">
              ({c.roamingDataGb.toFixed(2)} GB × {money(c.roamingRatePerGb, c.currency)}/GB)
            </span>
          </span>
          <span className="font-medium" data-testid="text-u360-roaming-cost">{money(c.roamingEstimate, c.currency)}</span>
        </div>
        <div className="border-t pt-3 flex items-center justify-between text-base">
          <span className="font-semibold">{t("u360.estimatedTotal")}</span>
          <span className="font-bold" data-testid="text-u360-total">{money(c.estimatedTotal, c.currency)}</span>
        </div>
        {c.tax && c.tax.taxDetails.length > 0 && (
          <details className="text-xs text-muted-foreground">
            <summary className="cursor-pointer">{t("u360.taxBreakdown")}</summary>
            <div className="mt-2 space-y-1">
              {c.tax.taxDetails.map((d) => (
                <div key={d.name} className="flex justify-between">
                  <span>{d.name}</span>
                  <span>{money(d.amount, c.currency)}</span>
                </div>
              ))}
            </div>
          </details>
        )}
      </CardContent>
    </Card>
  );
}

function SettingsCard({ data, staffUserId }: { data: User360; staffUserId?: string }) {
  const { t } = useLanguage();
  const { toast } = useToast();
  const isSelf = data.viewer === "self";
  const base = isSelf ? "/api/v1/me" : `/api/v1/subscribers/${staffUserId}`;
  const invalidateKey = isSelf ? ["/api/user360/me"] : ["/api/user360/users", staffUserId];

  const [phone, setPhone] = useState(data.profile?.phone ?? "");
  const [company, setCompany] = useState(data.profile?.company ?? "");
  const [emailNotif, setEmailNotif] = useState(data.preferences?.emailNotifications ?? true);
  const [usageAlerts, setUsageAlerts] = useState(data.preferences?.usageAlerts ?? true);

  useEffect(() => {
    setPhone(data.profile?.phone ?? "");
    setCompany(data.profile?.company ?? "");
    setEmailNotif(data.preferences?.emailNotifications ?? true);
    setUsageAlerts(data.preferences?.usageAlerts ?? true);
  }, [data.profile, data.preferences]);

  const save = useMutation({
    mutationFn: async () => {
      await apiRequest("PUT", `${base}/profile`, { phone, company });
      await apiRequest("PUT", `${base}/preferences`, {
        emailNotifications: emailNotif,
        usageAlerts,
      });
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: invalidateKey });
      toast({ title: t("u360.settingsSaved") });
    },
    onError: (err: Error) => toast({ title: t("common.error"), description: err.message, variant: "destructive" }),
  });

  return (
    <Card data-testid="card-u360-settings">
      <CardHeader>
        <div className="flex items-center gap-2">
          <Settings className="h-5 w-5 text-muted-foreground" />
          <CardTitle>{t("u360.settingsTitle")}</CardTitle>
        </div>
        <CardDescription>
          {isSelf ? t("u360.settingsDescSelf") : t("u360.settingsDescStaff")}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid sm:grid-cols-2 gap-3">
          <div>
            <Label htmlFor="u360-phone">{t("subscriber.settings.phone")}</Label>
            <Input id="u360-phone" value={phone ?? ""} onChange={(e) => setPhone(e.target.value)} className="mt-1.5" data-testid="input-u360-phone" />
          </div>
          <div>
            <Label htmlFor="u360-company">{t("subscriber.settings.company")}</Label>
            <Input id="u360-company" value={company ?? ""} onChange={(e) => setCompany(e.target.value)} className="mt-1.5" data-testid="input-u360-company" />
          </div>
        </div>
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <Label htmlFor="u360-email-notif">{t("subscriber.settings.emailNotifications")}</Label>
            <Switch id="u360-email-notif" checked={!!emailNotif} onCheckedChange={setEmailNotif} data-testid="switch-u360-email" />
          </div>
          <div className="flex items-center justify-between">
            <Label htmlFor="u360-usage-alerts">{t("subscriber.usage.enableAlerts")}</Label>
            <Switch id="u360-usage-alerts" checked={!!usageAlerts} onCheckedChange={setUsageAlerts} data-testid="switch-u360-alerts" />
          </div>
        </div>
        <Button onClick={() => save.mutate()} disabled={save.isPending} data-testid="button-u360-save">
          {save.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" /> : <Save className="h-3.5 w-3.5 mr-1.5" />}
          {t("common.save")}
        </Button>

        {/* Protected settings — step-up security placeholders (future task). */}
        <div className="border rounded-md p-3 space-y-2 bg-muted/40" data-testid="section-u360-protected">
          <div className="flex items-center gap-2 text-sm font-medium">
            <Lock className="h-4 w-4 text-muted-foreground" />
            {t("u360.protectedTitle")}
          </div>
          <p className="text-xs text-muted-foreground">{t("u360.protectedDesc")}</p>
          {[t("u360.protectedSim"), t("u360.protectedNumber"), t("u360.protectedPayment")].map((label) => (
            <div key={label} className="flex items-center justify-between text-sm opacity-60">
              <span>{label}</span>
              <Badge variant="outline" className="text-[10px]">
                <Lock className="h-2.5 w-2.5 mr-1" />
                {t("u360.protectedBadge")}
              </Badge>
            </div>
          ))}
        </div>
      </CardContent>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Policy Controls (Task #546)
// ---------------------------------------------------------------------------

interface PolicyDto {
  blockRiskyDestinations: boolean;
  restrictInternational: boolean;
  requireVerificationHighRisk: boolean;
  limitAction: "notify" | "throttle" | "pause";
  networkPriority: "standard" | "performance" | "saver";
  roamingMode: "roam_like_home" | "payg" | "blocked";
  dataSaver: boolean;
  spendCapUsd: string | null;
  roamingAlertUsd: string | null;
  categoryBudgets: Record<string, number> | null;
  language: string;
  largeText: boolean;
  reduceMotion: boolean;
  supportLevel: "self_serve" | "assisted";
}
interface PolicyCapsDto {
  allowedRoamingModes: Array<"roam_like_home" | "payg" | "blocked">;
  allowedNetworkPriorities: Array<"standard" | "performance" | "saver">;
  homeCountries: string[];
  budgetCategories: string[];
  planName: string | null;
  hasActivePlan: boolean;
}
interface PolicyResponse {
  policy: PolicyDto;
  capabilities: PolicyCapsDto;
  clamped?: Array<{ field: string; requested: unknown; applied: unknown }>;
}

// US/Mexico-first market ordering for the home-countries chips.
function orderCountries(countries: string[]): string[] {
  const first = ["United States", "USA", "US", "Mexico"];
  return [...countries].sort((a, b) => {
    const ia = first.findIndex((f) => a.toLowerCase() === f.toLowerCase());
    const ib = first.findIndex((f) => b.toLowerCase() === f.toLowerCase());
    return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
  });
}

function PolicySection({ icon: Icon, title, desc, children }: { icon: any; title: string; desc: string; children: React.ReactNode }) {
  return (
    <div className="border rounded-md p-3 space-y-3">
      <div>
        <div className="flex items-center gap-2 text-sm font-medium">
          <Icon className="h-4 w-4 text-muted-foreground" />
          {title}
        </div>
        <p className="text-xs text-muted-foreground mt-0.5">{desc}</p>
      </div>
      {children}
    </div>
  );
}

function PolicyControlsCard({ data, staffUserId }: { data: User360; staffUserId?: string }) {
  const { t } = useLanguage();
  const { toast } = useToast();
  const isSelf = data.viewer === "self";
  const queryKey = isSelf
    ? ["/api/v1/me/policies"]
    : ["/api/v1/subscribers", staffUserId, "policies"];
  const putUrl = isSelf ? "/api/v1/me/policies" : `/api/v1/subscribers/${staffUserId}/policies`;

  const q = useQuery<PolicyResponse>({ queryKey });
  const [draft, setDraft] = useState<PolicyDto | null>(null);

  useEffect(() => {
    if (q.data?.policy) setDraft(q.data.policy);
  }, [q.data?.policy]);

  const save = useMutation({
    mutationFn: async () => {
      if (!draft) return null;
      const res = await apiRequest("PUT", putUrl, {
        ...draft,
        spendCapUsd: draft.spendCapUsd === "" || draft.spendCapUsd == null ? null : Number(draft.spendCapUsd),
        roamingAlertUsd: draft.roamingAlertUsd === "" || draft.roamingAlertUsd == null ? null : Number(draft.roamingAlertUsd),
      });
      return (await res.json()) as PolicyResponse;
    },
    onSuccess: async (resp) => {
      await queryClient.invalidateQueries({ queryKey });
      const clampedCount = resp?.clamped?.length ?? 0;
      toast({
        title: t("u360.policy.saved"),
        description: clampedCount > 0 ? t("u360.policy.clampedNote") : undefined,
      });
    },
    onError: (err: Error) => toast({ title: t("common.error"), description: err.message, variant: "destructive" }),
  });

  const caps = q.data?.capabilities;

  if (q.isLoading || !draft || !caps) {
    return (
      <Card data-testid="card-u360-policy">
        <CardHeader>
          <div className="flex items-center gap-2">
            <SlidersHorizontal className="h-5 w-5 text-muted-foreground" />
            <CardTitle>{t("u360.policy.title")}</CardTitle>
          </div>
        </CardHeader>
        <CardContent>
          <Skeleton className="h-40 w-full" />
        </CardContent>
      </Card>
    );
  }

  const set = <K extends keyof PolicyDto>(key: K, value: PolicyDto[K]) =>
    setDraft((d) => (d ? { ...d, [key]: value } : d));

  const countries = orderCountries(caps.homeCountries);
  const actionHintKey = `u360.policy.actionHint.${draft.limitAction}`;

  return (
    <Card data-testid="card-u360-policy">
      <CardHeader>
        <div className="flex items-center gap-2">
          <SlidersHorizontal className="h-5 w-5 text-muted-foreground" />
          <CardTitle>{t("u360.policy.title")}</CardTitle>
          {caps.planName && (
            <Badge variant="outline" className="ml-auto text-[10px]" data-testid="badge-u360-policy-plan">
              {caps.planName}
            </Badge>
          )}
        </div>
        <CardDescription>{isSelf ? t("u360.policy.descSelf") : t("u360.policy.descStaff")}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid lg:grid-cols-2 gap-4">
          {/* Security */}
          <PolicySection icon={Shield} title={t("u360.policy.security")} desc={t("u360.policy.securityDesc")}>
            <div className="flex items-center justify-between gap-3">
              <div>
                <Label htmlFor="pol-block-risky">{t("u360.policy.blockRisky")}</Label>
                <p className="text-xs text-muted-foreground">{t("u360.policy.blockRiskyHint")}</p>
              </div>
              <Switch id="pol-block-risky" checked={draft.blockRiskyDestinations} onCheckedChange={(v) => set("blockRiskyDestinations", v)} data-testid="switch-policy-block-risky" />
            </div>
            <div className="flex items-center justify-between gap-3">
              <div>
                <Label htmlFor="pol-restrict-intl">{t("u360.policy.restrictIntl")}</Label>
                <p className="text-xs text-muted-foreground">
                  {t("u360.policy.restrictIntlHint").replace(
                    "{countries}",
                    countries.length > 0 ? countries.join(", ") : "—",
                  )}
                </p>
              </div>
              <Switch id="pol-restrict-intl" checked={draft.restrictInternational} onCheckedChange={(v) => set("restrictInternational", v)} data-testid="switch-policy-restrict-intl" />
            </div>
            <div className="flex items-center justify-between gap-3">
              <div>
                <Label htmlFor="pol-verif">{t("u360.policy.requireVerif")}</Label>
                <p className="text-xs text-muted-foreground">{t("u360.policy.requireVerifHint")}</p>
              </div>
              <Switch id="pol-verif" checked={draft.requireVerificationHighRisk} onCheckedChange={(v) => set("requireVerificationHighRisk", v)} data-testid="switch-policy-verif" />
            </div>
          </PolicySection>

          {/* Enforcement */}
          <PolicySection icon={ShieldAlert} title={t("u360.policy.enforcement")} desc={t("u360.policy.enforcementDesc")}>
            <div>
              <Label>{t("u360.policy.limitAction")}</Label>
              <Select value={draft.limitAction} onValueChange={(v) => set("limitAction", v as PolicyDto["limitAction"])}>
                <SelectTrigger className="mt-1.5" data-testid="select-policy-limit-action">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="notify">{t("u360.policy.actionNotify")}</SelectItem>
                  <SelectItem value="throttle">{t("u360.policy.actionThrottle")}</SelectItem>
                  <SelectItem value="pause">{t("u360.policy.actionPause")}</SelectItem>
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground mt-1.5">{t(actionHintKey)}</p>
            </div>
          </PolicySection>

          {/* Experience */}
          <PolicySection icon={Gauge} title={t("u360.policy.experience")} desc={t("u360.policy.experienceDesc")}>
            <div className="grid sm:grid-cols-2 gap-3">
              <div>
                <Label>{t("u360.policy.networkPriority")}</Label>
                <Select value={draft.networkPriority} onValueChange={(v) => set("networkPriority", v as PolicyDto["networkPriority"])}>
                  <SelectTrigger className="mt-1.5" data-testid="select-policy-priority">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {(["standard", "performance", "saver"] as const).map((p) => (
                      <SelectItem key={p} value={p} disabled={!caps.allowedNetworkPriorities.includes(p)}>
                        {t(p === "standard" ? "u360.policy.prioStandard" : p === "performance" ? "u360.policy.prioPerformance" : "u360.policy.prioSaver")}
                        {!caps.allowedNetworkPriorities.includes(p) ? ` — ${t("u360.policy.notAllowedByPlan")}` : ""}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label>{t("u360.policy.roamingMode")}</Label>
                <Select value={draft.roamingMode} onValueChange={(v) => set("roamingMode", v as PolicyDto["roamingMode"])}>
                  <SelectTrigger className="mt-1.5" data-testid="select-policy-roaming">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {(["roam_like_home", "payg", "blocked"] as const).map((m) => (
                      <SelectItem key={m} value={m} disabled={!caps.allowedRoamingModes.includes(m)}>
                        {t(m === "roam_like_home" ? "u360.policy.roamRlh" : m === "payg" ? "u360.policy.roamPayg" : "u360.policy.roamBlocked")}
                        {!caps.allowedRoamingModes.includes(m) ? ` — ${t("u360.policy.notAllowedByPlan")}` : ""}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground mt-1.5">{t("u360.policy.roamingHint")}</p>
              </div>
            </div>
            <div className="flex items-center justify-between gap-3">
              <div>
                <Label htmlFor="pol-data-saver">{t("u360.policy.dataSaver")}</Label>
                <p className="text-xs text-muted-foreground">{t("u360.policy.dataSaverHint")}</p>
              </div>
              <Switch id="pol-data-saver" checked={draft.dataSaver} onCheckedChange={(v) => set("dataSaver", v)} data-testid="switch-policy-data-saver" />
            </div>
          </PolicySection>

          {/* Cost */}
          <PolicySection icon={Wallet} title={t("u360.policy.cost")} desc={t("u360.policy.costDesc")}>
            <div className="grid sm:grid-cols-2 gap-3">
              <div>
                <Label htmlFor="pol-spend-cap">{t("u360.policy.spendCap")}</Label>
                <Input
                  id="pol-spend-cap"
                  type="number"
                  min="0"
                  step="1"
                  value={draft.spendCapUsd ?? ""}
                  onChange={(e) => set("spendCapUsd", e.target.value)}
                  className="mt-1.5"
                  data-testid="input-policy-spend-cap"
                />
              </div>
              <div>
                <Label htmlFor="pol-roam-alert">{t("u360.policy.roamingAlert")}</Label>
                <Input
                  id="pol-roam-alert"
                  type="number"
                  min="0"
                  step="1"
                  value={draft.roamingAlertUsd ?? ""}
                  onChange={(e) => set("roamingAlertUsd", e.target.value)}
                  className="mt-1.5"
                  data-testid="input-policy-roaming-alert"
                />
              </div>
            </div>
            <p className="text-xs text-muted-foreground">{t("u360.policy.spendCapHint")}</p>
            <div>
              <Label>{t("u360.policy.budgets")}</Label>
              {caps.budgetCategories.length === 0 ? (
                <p className="text-xs text-muted-foreground mt-1">{t("u360.policy.noBudgetCategories")}</p>
              ) : (
                <div className="grid sm:grid-cols-2 gap-2 mt-1.5">
                  {caps.budgetCategories.map((cat) => (
                    <div key={cat} className="flex items-center gap-2">
                      <span className="text-xs flex-1 truncate">{cat}</span>
                      <Input
                        type="number"
                        min="0"
                        step="1"
                        className="w-24 h-8"
                        value={draft.categoryBudgets?.[cat] ?? ""}
                        onChange={(e) => {
                          const next = { ...(draft.categoryBudgets ?? {}) };
                          if (e.target.value === "") delete next[cat];
                          else next[cat] = Number(e.target.value);
                          set("categoryBudgets", Object.keys(next).length > 0 ? next : null);
                        }}
                        data-testid={`input-policy-budget-${cat}`}
                      />
                    </div>
                  ))}
                </div>
              )}
              <p className="text-xs text-muted-foreground mt-1">{t("u360.policy.budgetsHint")}</p>
            </div>
          </PolicySection>
        </div>

        {/* Accessibility & support */}
        <PolicySection icon={Accessibility} title={t("u360.policy.accessibility")} desc={t("u360.policy.accessibilityDesc")}>
          <div className="grid sm:grid-cols-2 gap-3">
            <div>
              <Label>{t("u360.policy.language")}</Label>
              <Select value={draft.language} onValueChange={(v) => set("language", v)}>
                <SelectTrigger className="mt-1.5" data-testid="select-policy-language">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="en">English</SelectItem>
                  <SelectItem value="es">Español</SelectItem>
                  <SelectItem value="fr">Français</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>{t("u360.policy.supportLevel")}</Label>
              <Select value={draft.supportLevel} onValueChange={(v) => set("supportLevel", v as PolicyDto["supportLevel"])}>
                <SelectTrigger className="mt-1.5" data-testid="select-policy-support-level">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="self_serve">{t("u360.policy.supportSelf")}</SelectItem>
                  <SelectItem value="assisted">{t("u360.policy.supportAssisted")}</SelectItem>
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground mt-1.5">{t("u360.policy.supportHint")}</p>
            </div>
          </div>
          <div className="flex flex-wrap gap-x-6 gap-y-3">
            <div className="flex items-center gap-2">
              <Switch id="pol-large-text" checked={draft.largeText} onCheckedChange={(v) => set("largeText", v)} data-testid="switch-policy-large-text" />
              <Label htmlFor="pol-large-text">{t("u360.policy.largeText")}</Label>
            </div>
            <div className="flex items-center gap-2">
              <Switch id="pol-reduce-motion" checked={draft.reduceMotion} onCheckedChange={(v) => set("reduceMotion", v)} data-testid="switch-policy-reduce-motion" />
              <Label htmlFor="pol-reduce-motion">{t("u360.policy.reduceMotion")}</Label>
            </div>
          </div>
        </PolicySection>

        <Button onClick={() => save.mutate()} disabled={save.isPending} data-testid="button-policy-save">
          {save.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" /> : <Save className="h-3.5 w-3.5 mr-1.5" />}
          {t("u360.policy.save")}
        </Button>
      </CardContent>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Data & Value Exchange (Task #547) — subscriber self-view only.
// Nothing is shared by default; each category is an explicit opt-in that can
// be revoked at any time, and granting unlocks eligible offers below.
// ---------------------------------------------------------------------------

interface ConsentCategoryState {
  category: string;
  status: "granted" | "revoked";
  grantedAt: string | null;
  revokedAt: string | null;
  purposeText: string | null;
}
interface ConsentMe {
  categories: ConsentCategoryState[];
  history: { category: string; action: string; createdAt: string | null }[];
}
interface EligibleOffer {
  id: string;
  title: string;
  description: string;
  category: string;
  requiredConsentCategory: string | null;
  brandId: string | null;
  myResponse: string | null;
}

function ValueExchangeCard() {
  const { t } = useLanguage();
  const { toast } = useToast();
  const consents = useQuery<ConsentMe>({ queryKey: ["/api/consent/me"] });
  const offersQ = useQuery<{ offers: EligibleOffer[] }>({ queryKey: ["/api/consent/me/offers"] });

  const setConsent = useMutation({
    mutationFn: async ({ category, action }: { category: string; action: "grant" | "revoke" }) =>
      apiRequest("POST", `/api/consent/me/${category}`, { action }),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["/api/consent/me"] }),
        queryClient.invalidateQueries({ queryKey: ["/api/consent/me/offers"] }),
      ]);
      toast({ title: t("u360.consent.updated") });
    },
    onError: () => toast({ title: t("common.error"), variant: "destructive" }),
  });

  const respond = useMutation({
    mutationFn: async ({ offerId, response }: { offerId: string; response: string }) =>
      apiRequest("POST", `/api/consent/me/offers/${offerId}/respond`, { response }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["/api/consent/me/offers"] });
    },
    onError: () => toast({ title: t("common.error"), variant: "destructive" }),
  });

  const byCat = new Map((consents.data?.categories ?? []).map((c) => [c.category, c]));
  const offers = offersQ.data?.offers ?? [];
  const visibleOffers = offers.filter((o) => o.myResponse !== "dismissed");

  return (
    <Card data-testid="card-u360-value-exchange">
      <CardHeader>
        <div className="flex items-center gap-2">
          <Handshake className="h-5 w-5 text-muted-foreground" />
          <div>
            <CardTitle className="text-lg">{t("u360.consent.title")}</CardTitle>
            <CardDescription>{t("u360.consent.desc")}</CardDescription>
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-5">
        <p className="text-xs text-muted-foreground">{t("u360.consent.none")}</p>
        {consents.isLoading ? (
          <Skeleton className="h-32 w-full" />
        ) : (
          <div className="space-y-3">
            {CONSENT_CATEGORIES.map((def) => {
              const state = byCat.get(def.id);
              const granted = state?.status === "granted";
              return (
                <div
                  key={def.id}
                  className="border rounded-md p-3 flex items-start justify-between gap-3 flex-wrap"
                  data-testid={`row-consent-${def.id}`}
                >
                  <div className="space-y-1 min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-sm font-medium">{t(`consent.cat.${def.id}.title`)}</span>
                      {granted ? (
                        <Badge className="text-[10px] bg-emerald-600 hover:bg-emerald-600 text-white">
                          <ShieldCheck className="h-2.5 w-2.5 mr-1" />
                          {t("u360.consent.granted")}
                        </Badge>
                      ) : (
                        <Badge variant="outline" className="text-[10px]">
                          <Lock className="h-2.5 w-2.5 mr-1" />
                          {t("u360.consent.revoked")}
                        </Badge>
                      )}
                    </div>
                    <p className="text-xs text-muted-foreground">
                      <span className="font-medium">{t("u360.consent.shares")}:</span> {t(`consent.cat.${def.id}.shares`)}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      <span className="font-medium">{t("u360.consent.value")}:</span> {t(`consent.cat.${def.id}.value`)}
                    </p>
                  </div>
                  <Switch
                    checked={granted}
                    disabled={setConsent.isPending}
                    onCheckedChange={(next) =>
                      setConsent.mutate({ category: def.id, action: next ? "grant" : "revoke" })
                    }
                    data-testid={`switch-consent-${def.id}`}
                  />
                </div>
              );
            })}
          </div>
        )}

        <div className="border-t pt-4 space-y-3">
          <div className="flex items-center gap-2">
            <Gift className="h-4 w-4 text-muted-foreground" />
            <span className="text-sm font-medium">{t("u360.offers.title")}</span>
          </div>
          <p className="text-xs text-muted-foreground">{t("u360.offers.desc")}</p>
          {offersQ.isLoading ? (
            <Skeleton className="h-16 w-full" />
          ) : visibleOffers.length === 0 ? (
            <p className="text-sm text-muted-foreground" data-testid="text-offers-empty">{t("u360.offers.none")}</p>
          ) : (
            <div className="space-y-2">
              {visibleOffers.map((o) => (
                <div key={o.id} className="border rounded-md p-3 space-y-2" data-testid={`row-offer-${o.id}`}>
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-sm font-medium">{o.title}</span>
                    <Badge variant="secondary" className="text-[10px]">{o.category}</Badge>
                    {o.myResponse === "accepted" && (
                      <Badge className="text-[10px] bg-emerald-600 hover:bg-emerald-600 text-white">
                        <Check className="h-2.5 w-2.5 mr-1" />
                        {t("u360.offers.accepted")}
                      </Badge>
                    )}
                    {o.myResponse === "interested" && (
                      <Badge variant="outline" className="text-[10px]">{t("u360.offers.interestedBadge")}</Badge>
                    )}
                  </div>
                  <p className="text-xs text-muted-foreground">{o.description}</p>
                  {o.myResponse !== "accepted" && (
                    <div className="flex items-center gap-2 flex-wrap">
                      {o.myResponse !== "interested" && (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={respond.isPending}
                          onClick={() => respond.mutate({ offerId: o.id, response: "interested" })}
                          data-testid={`button-offer-interested-${o.id}`}
                        >
                          {t("u360.offers.interested")}
                        </Button>
                      )}
                      <Button
                        size="sm"
                        disabled={respond.isPending}
                        onClick={() => respond.mutate({ offerId: o.id, response: "accepted" })}
                        data-testid={`button-offer-accept-${o.id}`}
                      >
                        {t("u360.offers.accept")}
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={respond.isPending}
                        onClick={() => respond.mutate({ offerId: o.id, response: "dismissed" })}
                        data-testid={`button-offer-dismiss-${o.id}`}
                      >
                        {t("u360.offers.dismiss")}
                      </Button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

// Staff-side: consent-gated diagnostics panel. English-only (staff surface).
interface DiagnosticsPayload {
  shared: boolean;
  diagnostics?: {
    lineStatus: string | null;
    oxioSyncStatus: string | null;
    subscriptionStatus: string | null;
    planName: string | null;
    recentNetworkEvents: { kind: string; detail: string | null; at: string | null }[];
  };
}

function StaffDiagnosticsCard({ userId }: { userId: string }) {
  const q = useQuery<DiagnosticsPayload>({
    queryKey: ["/api/consent/users", userId, "diagnostics"],
    enabled: !!userId,
  });
  return (
    <Card data-testid="card-u360-diagnostics">
      <CardHeader>
        <div className="flex items-center gap-2">
          <Stethoscope className="h-5 w-5 text-muted-foreground" />
          <div>
            <CardTitle className="text-lg">Network diagnostics</CardTitle>
            <CardDescription>Shared only with the subscriber's explicit consent (Data & Value Exchange)</CardDescription>
          </div>
        </div>
      </CardHeader>
      <CardContent>
        {q.isLoading ? (
          <Skeleton className="h-20 w-full" />
        ) : !q.data ? (
          <p className="text-sm text-muted-foreground">Diagnostics unavailable.</p>
        ) : !q.data.shared ? (
          <div className="flex items-start gap-2 text-sm text-muted-foreground" data-testid="text-diagnostics-not-shared">
            <Lock className="h-4 w-4 mt-0.5 shrink-0" />
            <p>
              Not shared — this subscriber has not granted the network-diagnostics consent. You can let them
              know that enabling it on their My 360 page unlocks faster troubleshooting.
            </p>
          </div>
        ) : (
          <div className="space-y-3" data-testid="section-diagnostics-shared">
            <div className="grid sm:grid-cols-2 gap-2 text-sm">
              <div className="flex justify-between border rounded-md px-3 py-2">
                <span className="text-muted-foreground">Line status</span>
                <span className="font-medium">{q.data.diagnostics?.lineStatus ?? "unknown"}</span>
              </div>
              <div className="flex justify-between border rounded-md px-3 py-2">
                <span className="text-muted-foreground">Provisioning</span>
                <span className="font-medium">{q.data.diagnostics?.oxioSyncStatus ?? "unknown"}</span>
              </div>
              <div className="flex justify-between border rounded-md px-3 py-2">
                <span className="text-muted-foreground">Subscription</span>
                <span className="font-medium">
                  {q.data.diagnostics?.subscriptionStatus ?? "none"}
                  {q.data.diagnostics?.planName ? ` · ${q.data.diagnostics.planName}` : ""}
                </span>
              </div>
            </div>
            <div>
              <p className="text-xs font-medium mb-1.5">Recent network events</p>
              {(q.data.diagnostics?.recentNetworkEvents ?? []).length === 0 ? (
                <p className="text-xs text-muted-foreground">No recent events.</p>
              ) : (
                <div className="space-y-1">
                  {q.data.diagnostics!.recentNetworkEvents.map((ev, i) => (
                    <div key={i} className="text-xs flex items-center justify-between gap-2 border rounded px-2 py-1.5">
                      <span className="truncate">{ev.detail || ev.kind}</span>
                      <span className="text-muted-foreground shrink-0">
                        {ev.at ? new Date(ev.at).toLocaleString() : ""}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Page body shared between self and staff modes
// ---------------------------------------------------------------------------

function User360Body({ data, staffUserId, onReveal }: { data: User360; staffUserId?: string; onReveal?: () => void }) {
  return (
    <div className="space-y-6">
      <IdentityCard data={data} onReveal={onReveal} />
      <div className="grid lg:grid-cols-2 gap-6">
        <UsageCard data={data} />
        <CostCard data={data} />
      </div>
      <LabelsCard data={data} />
      <PolicyControlsCard data={data} staffUserId={staffUserId} />
      {data.viewer === "self" ? <ValueExchangeCard /> : staffUserId ? <StaffDiagnosticsCard userId={staffUserId} /> : null}
      <SettingsCard data={data} staffUserId={staffUserId} />
    </div>
  );
}

function LoadingBody() {
  return (
    <div className="space-y-6">
      <Skeleton className="h-32 w-full" />
      <div className="grid lg:grid-cols-2 gap-6">
        <Skeleton className="h-64 w-full" />
        <Skeleton className="h-64 w-full" />
      </div>
      <Skeleton className="h-40 w-full" />
    </div>
  );
}

// Subscriber self-view — inside the portal layout.
export function MeUser360() {
  const { t } = useLanguage();
  const q = useQuery<User360>({ queryKey: ["/api/user360/me"] });
  return (
    <SubscriberLayout>
      <div className="space-y-6">
        <div>
          <h1 className="text-2xl md:text-3xl font-bold tracking-tight" data-testid="heading-me-user360">
            {t("u360.title")}
          </h1>
          <p className="text-muted-foreground mt-1">{t("u360.subtitleSelf")}</p>
        </div>
        <MyNetworkAgentChat />
        {q.isLoading ? <LoadingBody /> : q.data ? <User360Body data={q.data} /> : (
          <Card><CardContent className="py-10 text-center text-muted-foreground">{t("common.error")}</CardContent></Card>
        )}
        {/* Task #548: D2C observability + user-scoped Network 360 agent */}
        <Network360ObservabilityCard />
      </div>
    </SubscriberLayout>
  );
}

// Staff view — reached from WNOC and the agent CRM.
export function StaffUser360() {
  const [, params] = useRoute("/staff/user360/:userId");
  const userId = params?.userId;
  const { toast } = useToast();
  const [ackOpen, setAckOpen] = useState(false);
  const [reason, setReason] = useState("");

  const q = useQuery<User360>({
    queryKey: ["/api/user360/users", userId],
    enabled: !!userId,
  });

  const ack = useMutation({
    mutationFn: async () =>
      apiRequest("POST", `/api/agent-crm/users/${userId}/cpni-ack`, { reason }),
    onSuccess: async () => {
      setAckOpen(false);
      setReason("");
      await queryClient.invalidateQueries({ queryKey: ["/api/user360/users", userId] });
      toast({ title: "CPNI access acknowledged" });
    },
    onError: (err: Error) => toast({ title: "Error", description: err.message, variant: "destructive" }),
  });

  return (
    <div className="min-h-screen bg-background">
      <div className="max-w-5xl mx-auto p-4 md:p-6 space-y-6">
        <div className="flex items-center gap-3 flex-wrap">
          <Button variant="ghost" size="sm" onClick={() => window.history.back()} data-testid="button-u360-back">
            <ArrowLeft className="h-4 w-4 mr-1.5" />
            Back
          </Button>
          <h1 className="text-2xl font-bold tracking-tight" data-testid="heading-staff-user360">User 360</h1>
          {q.data && (
            <Badge variant={q.data.cpniAck ? "default" : "secondary"} className="ml-auto">
              {q.data.cpniAck ? "CPNI acknowledged" : "CPNI masked"}
            </Badge>
          )}
        </div>
        {q.isLoading ? (
          <LoadingBody />
        ) : q.data ? (
          <>
            <User360Body data={q.data} staffUserId={userId} onReveal={() => setAckOpen(true)} />
            {/* Task #548: same D2C observability feed the subscriber sees on
                their own portal — reached from the WNOC drill-down. */}
            <Network360ObservabilityCard
              queryKey={["/api/user360/users", userId, "observability"]}
              description="This subscriber's connection — the same live view they see in their own portal (no CPNI identifiers)"
            />
          </>
        ) : (
          <Card><CardContent className="py-10 text-center text-muted-foreground">Unable to load this subscriber.</CardContent></Card>
        )}
      </div>

      <Dialog open={ackOpen} onOpenChange={setAckOpen}>
        <DialogContent data-testid="dialog-u360-cpni">
          <DialogHeader>
            <DialogTitle>CPNI acknowledgement</DialogTitle>
            <DialogDescription>
              You are about to view Customer Proprietary Network Information. Provide a business reason — this is recorded in the audit trail.
            </DialogDescription>
          </DialogHeader>
          <Textarea
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="e.g. Investigating roaming charges for ticket #123"
            data-testid="input-u360-cpni-reason"
          />
          <DialogFooter>
            <Button variant="outline" onClick={() => setAckOpen(false)}>Cancel</Button>
            <Button onClick={() => ack.mutate()} disabled={reason.trim().length < 3 || ack.isPending} data-testid="button-u360-cpni-confirm">
              {ack.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" />}
              I acknowledge
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
