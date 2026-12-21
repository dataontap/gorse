import { useState, useMemo, useEffect } from "react";
import { useParams, useLocation } from "wouter";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "wouter";
import {
  Card, CardContent, CardHeader, CardTitle, CardDescription,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Slider } from "@/components/ui/slider";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import {
  LineChart, Line, BarChart, Bar, AreaChart, Area,
  PieChart, Pie, Cell, XAxis, YAxis, CartesianGrid,
  Tooltip, ResponsiveContainer, Legend, ReferenceLine,
} from "recharts";
import {
  ArrowLeft, Save, TrendingUp, Users, DollarSign, BarChart3,
  Settings, Layers, Activity, RefreshCw, Download, Globe,
  Info, ChevronRight, ChevronLeft, Building2, Zap,
} from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";
import { runBusinessPlanEngine, type BusinessPlanInputs } from "@/lib/business-plan-engine";
import { getCountryDefaults, getEmptyInputs } from "@/lib/business-plan-defaults";
import { ThemeToggle } from "@/components/ThemeToggle";
import { LanguageSelector } from "@/components/LanguageSelector";
import { useLanguage } from "@/components/LanguageProvider";
import type { User, Organization, Brand } from "@shared/schema";
import { useIsPartnerView } from "@/hooks/use-partner-view";

// ----- Helpers -----
const fmt = (n: number, decimals = 0) =>
  new Intl.NumberFormat("en-US", { maximumFractionDigits: decimals }).format(n);
const fmtM = (n: number) => {
  if (Math.abs(n) >= 1_000_000) return `$${(n / 1_000_000).toFixed(1)}M`;
  if (Math.abs(n) >= 1_000) return `$${(n / 1_000).toFixed(0)}K`;
  return `$${n.toFixed(0)}`;
};
const fmtPct = (n: number) => `${n.toFixed(1)}%`;

const SCENARIO_COLORS = {
  base: "#3b82f6",
  optimistic: "#22c55e",
  pessimistic: "#ef4444",
};
const CHART_COLORS = ["#3b82f6", "#22c55e", "#f59e0b", "#ef4444", "#8b5cf6", "#06b6d4"];

// ----- Number field helper -----
function NumField({
  label, value, onChange, min, max, step = 1, prefix = "", suffix = "", hint = "",
}: {
  label: string; value: number; onChange: (v: number) => void;
  min?: number; max?: number; step?: number; prefix?: string; suffix?: string; hint?: string;
}) {
  return (
    <div className="space-y-1">
      <Label className="text-sm">{label}</Label>
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      <div className="flex items-center gap-1">
        {prefix && <span className="text-sm text-muted-foreground">{prefix}</span>}
        <Input
          type="number"
          value={value}
          min={min}
          max={max}
          step={step}
          onChange={(e) => onChange(parseFloat(e.target.value) || 0)}
          className="h-8 text-sm"
        />
        {suffix && <span className="text-sm text-muted-foreground">{suffix}</span>}
      </div>
    </div>
  );
}

function SectionHeader({ title, description }: { title: string; description?: string }) {
  return (
    <div className="mb-4">
      <h3 className="font-semibold text-sm uppercase tracking-wide text-muted-foreground">{title}</h3>
      {description && <p className="text-xs text-muted-foreground mt-0.5">{description}</p>}
      <Separator className="mt-2" />
    </div>
  );
}

// ----- Tab 1: Setup -----
function SetupTab({
  inputs, onChange, onLoadDefaults, planName, onPlanNameChange,
  organizationId, brandId, onOrganizationChange, onBrandChange,
  organizations, brands, isPartner,
}: {
  inputs: BusinessPlanInputs;
  onChange: (patch: Partial<BusinessPlanInputs>) => void;
  onLoadDefaults: (country: string) => void;
  planName: string;
  onPlanNameChange: (n: string) => void;
  organizationId: string | null;
  brandId: string | null;
  onOrganizationChange: (orgId: string | null) => void;
  onBrandChange: (brandId: string | null) => void;
  organizations: Organization[];
  brands: Brand[];
  isPartner: boolean;
}) {
  const [showDefaultsDialog, setShowDefaultsDialog] = useState(false);
  const [pendingCountry, setPendingCountry] = useState("");

  const handleCountryChange = (c: string) => {
    setPendingCountry(c);
    setShowDefaultsDialog(true);
  };

  return (
    <div className="space-y-6 p-4">
      <Dialog open={showDefaultsDialog} onOpenChange={setShowDefaultsDialog}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Load Country Defaults?</DialogTitle>
            <DialogDescription>
              Load default market inputs for {pendingCountry}? This will overwrite your current market and pricing inputs with pre-configured values for this market.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => { onChange({ country: pendingCountry }); setShowDefaultsDialog(false); }}>
              Keep Current Inputs
            </Button>
            <Button onClick={() => { onLoadDefaults(pendingCountry); setShowDefaultsDialog(false); }}>
              Load {pendingCountry} Defaults
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <SectionHeader
        title="Plan Identity"
        description={isPartner
          ? "Plans are scoped to your organization. Optionally tag this plan to one of your brands."
          : "Optionally attribute this plan to a partner organization and one of its brands."}
      />
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div className="space-y-1">
          <Label>Plan Name</Label>
          <Input
            value={planName}
            onChange={(e) => onPlanNameChange(e.target.value)}
            placeholder="e.g. US Market Base Model 2025"
            className="h-8"
            data-testid="input-plan-name"
          />
        </div>
        {!isPartner && (
          <div className="space-y-1">
            <Label>Organization</Label>
            <Select
              value={organizationId ?? "__none__"}
              onValueChange={(v) => {
                onOrganizationChange(v === "__none__" ? null : v);
                onBrandChange(null);
              }}
            >
              <SelectTrigger className="h-8" data-testid="select-plan-organization">
                <SelectValue placeholder="Unassigned (legacy)" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="__none__">Unassigned (legacy / admin-only)</SelectItem>
                {organizations.map((o) => (
                  <SelectItem key={o.id} value={o.id}>{o.name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        )}
        <div className="space-y-1">
          <Label>Brand (optional)</Label>
          <Select
            value={brandId ?? "__none__"}
            onValueChange={(v) => onBrandChange(v === "__none__" ? null : v)}
          >
            <SelectTrigger className="h-8" data-testid="select-plan-brand">
              <SelectValue placeholder="No brand" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="__none__">No brand</SelectItem>
              {brands
                .filter((b) => !organizationId || b.organizationId === organizationId)
                .map((b) => (
                  <SelectItem key={b.id} value={b.id}>{b.name}</SelectItem>
                ))}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1">
          <Label>Market Country</Label>
          <Select value={inputs.country} onValueChange={handleCountryChange}>
            <SelectTrigger className="h-8">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="USA">🇺🇸 USA</SelectItem>
              <SelectItem value="Canada">🇨🇦 Canada</SelectItem>
              <SelectItem value="Mexico">🇲🇽 Mexico</SelectItem>
              <SelectItem value="Global">🌐 Global</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1">
          <Label>Launch Month (YYYY-MM)</Label>
          <Input
            type="month"
            value={inputs.launchMonth}
            onChange={(e) => onChange({ launchMonth: e.target.value })}
            className="h-8"
          />
        </div>
        <div className="space-y-1">
          <Label>Years of Operation: <strong>{inputs.yearsOfOperation}</strong></Label>
          <Slider
            min={1} max={7} step={1}
            value={[inputs.yearsOfOperation]}
            onValueChange={([v]) => onChange({ yearsOfOperation: v })}
            className="mt-2"
          />
          <div className="flex justify-between text-xs text-muted-foreground">
            <span>1 yr</span><span>7 yrs</span>
          </div>
        </div>
      </div>

      <SectionHeader title="Scenarios" description="Select which scenarios to model and compute." />
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        {(["base", "optimistic", "pessimistic"] as const).map((s) => (
          <div key={s} className="flex items-center justify-between rounded-lg border p-3">
            <div>
              <p className="font-medium text-sm capitalize">{s === "base" ? "Base Case" : s}</p>
              <p className="text-xs text-muted-foreground">
                {s === "base" ? "Core model" : s === "optimistic" ? "+20% members, lower churn" : "-20% members, higher churn"}
              </p>
            </div>
            <Switch
              checked={inputs.scenarios[s]}
              onCheckedChange={(v) => onChange({ scenarios: { ...inputs.scenarios, [s]: v } })}
              disabled={s === "base"}
            />
          </div>
        ))}
      </div>

      <SectionHeader title="Scenario Multipliers" description="Fine-tune how optimistic and pessimistic scenarios diverge from base." />
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
        <NumField label="Optimistic Member Growth" value={inputs.scenarioMultipliers.optimisticMemberGrowth}
          onChange={(v) => onChange({ scenarioMultipliers: { ...inputs.scenarioMultipliers, optimisticMemberGrowth: v } })}
          step={0.1} min={1} suffix="×" />
        <NumField label="Optimistic Churn Delta" value={inputs.scenarioMultipliers.optimisticChurnDelta}
          onChange={(v) => onChange({ scenarioMultipliers: { ...inputs.scenarioMultipliers, optimisticChurnDelta: v } })}
          step={0.1} suffix="pp" hint="Negative = lower churn" />
        <NumField label="Pessimistic Member Growth" value={inputs.scenarioMultipliers.pessimisticMemberGrowth}
          onChange={(v) => onChange({ scenarioMultipliers: { ...inputs.scenarioMultipliers, pessimisticMemberGrowth: v } })}
          step={0.1} max={1} suffix="×" />
        <NumField label="Pessimistic Churn Delta" value={inputs.scenarioMultipliers.pessimisticChurnDelta}
          onChange={(v) => onChange({ scenarioMultipliers: { ...inputs.scenarioMultipliers, pessimisticChurnDelta: v } })}
          step={0.1} suffix="pp" hint="Positive = higher churn" />
      </div>

      <SectionHeader title="Launch Stages" description="Define up to 4 named stages with their start month offset from launch." />
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        {inputs.stages.map((stage, i) => (
          <div key={i} className="flex items-center gap-2 rounded-lg border p-3">
            <Badge variant="outline" className="text-xs shrink-0">Stage {i}</Badge>
            <Input
              value={stage.name}
              onChange={(e) => {
                const s = [...inputs.stages];
                s[i] = { ...s[i], name: e.target.value };
                onChange({ stages: s });
              }}
              placeholder="Stage name"
              className="h-7 flex-1"
            />
            <div className="flex items-center gap-1 shrink-0">
              <span className="text-xs text-muted-foreground">Month</span>
              <Input
                type="number"
                value={stage.startMonthOffset}
                min={0}
                onChange={(e) => {
                  const s = [...inputs.stages];
                  s[i] = { ...s[i], startMonthOffset: parseInt(e.target.value) || 0 };
                  onChange({ stages: s });
                }}
                className="h-7 w-16 text-sm"
              />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

// ----- Tab 2: Market & Subscribers -----
function MarketTab({ inputs, onChange }: { inputs: BusinessPlanInputs; onChange: (patch: Partial<BusinessPlanInputs>) => void }) {
  return (
    <div className="space-y-6 p-4">
      <SectionHeader title="Market Size" />
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-4">
        <NumField label="Population at BOP" value={inputs.populationBOP} onChange={(v) => onChange({ populationBOP: v })} min={0} step={1000000} />
        <NumField label="Target Market %" value={inputs.targetMarketPct} onChange={(v) => onChange({ targetMarketPct: v })} min={0} max={100} step={0.1} suffix="%" />
        <NumField label="Population YOY Growth %" value={inputs.populationGrowthPct} onChange={(v) => onChange({ populationGrowthPct: v })} min={-5} max={10} step={0.1} suffix="%" />
        <NumField label="Device Compatibility %" value={inputs.devicesCompatibilityPct} onChange={(v) => onChange({ devicesCompatibilityPct: v })} min={0} max={100} step={0.5} suffix="%" hint="Of target market" />
        <NumField label="Service Compatibility %" value={inputs.serviceCompatibilityPct} onChange={(v) => onChange({ serviceCompatibilityPct: v })} min={0} max={100} step={0.5} suffix="%" hint="On compatible devices" />
      </div>

      <SectionHeader title="Member Acquisition" />
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-4">
        <NumField label="New Member Additions / Month (Base)" value={inputs.newMemberAdditionsBase} onChange={(v) => onChange({ newMemberAdditionsBase: v })} min={0} step={100} />
        <NumField label="Monthly Growth Rate %" value={inputs.newMemberGrowthPct} onChange={(v) => onChange({ newMemberGrowthPct: v })} min={0} max={50} step={0.5} suffix="%" />
        <NumField label="Wireless Conversion % (New Members)" value={inputs.wirelessConversionPct} onChange={(v) => onChange({ wirelessConversionPct: v })} min={0} max={100} step={0.5} suffix="%" hint="% of new members who activate wireless" />
        <NumField label="Existing Member Activation % / Month" value={inputs.existingMembersActivatingWirelessPct} onChange={(v) => onChange({ existingMembersActivatingWirelessPct: v })} min={0} max={20} step={0.1} suffix="%" />
      </div>

      <SectionHeader title="Churn" />
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-4">
        <NumField label="Wireless Subscriber Churn % / Month" value={inputs.wirelessChurnPct} onChange={(v) => onChange({ wirelessChurnPct: v })} min={0} max={30} step={0.1} suffix="%" />
        <NumField label="VAS / App Member Churn % / Month" value={inputs.vasChurnPct} onChange={(v) => onChange({ vasChurnPct: v })} min={0} max={30} step={0.1} suffix="%" />
      </div>

      <SectionHeader title="Subscription Mix" description="How wireless subscribers are distributed across plan tiers (must equal 100%)" />
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
        <NumField label="30-day BASIC %" value={inputs.mix30Basic} onChange={(v) => onChange({ mix30Basic: v })} min={0} max={100} step={1} suffix="%" />
        <NumField label="30-day FULL %" value={inputs.mix30Full} onChange={(v) => onChange({ mix30Full: v })} min={0} max={100} step={1} suffix="%" />
        <NumField label="365-day BASIC %" value={inputs.mix365Basic} onChange={(v) => onChange({ mix365Basic: v })} min={0} max={100} step={1} suffix="%" />
        <NumField label="365-day FULL %" value={inputs.mix365Full} onChange={(v) => onChange({ mix365Full: v })} min={0} max={100} step={1} suffix="%" />
      </div>
      <div className="rounded-lg bg-muted px-3 py-2 text-sm">
        Mix total: <strong>{inputs.mix30Basic + inputs.mix30Full + inputs.mix365Basic + inputs.mix365Full}%</strong>
        {inputs.mix30Basic + inputs.mix30Full + inputs.mix365Basic + inputs.mix365Full !== 100 && (
          <span className="text-yellow-600 dark:text-yellow-400 ml-2">(Should equal 100% — engine normalizes automatically)</span>
        )}
      </div>

      <SectionHeader title="Wireless Add-ons" />
      <div className="grid grid-cols-2 gap-4">
        <NumField label="Wireless Subscribers with Add-ons %" value={inputs.wirelessAddOnPct} onChange={(v) => onChange({ wirelessAddOnPct: v })} min={0} max={100} step={1} suffix="%" />
        <NumField label="Average Add-on Fee / Month" value={inputs.wirelessAddOnFee} onChange={(v) => onChange({ wirelessAddOnFee: v })} min={0} step={0.5} prefix="$" />
      </div>
    </div>
  );
}

// ----- Tab 3: Pricing & Products -----
function PricingTab({ inputs, onChange }: { inputs: BusinessPlanInputs; onChange: (patch: Partial<BusinessPlanInputs>) => void }) {
  return (
    <div className="space-y-6 p-4">
      <SectionHeader title="Wireless Service Pricing" description="Monthly subscription prices charged to subscribers" />
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
        <NumField label="BASIC 30-day Price" value={inputs.basic30Price} onChange={(v) => onChange({ basic30Price: v })} min={0} step={0.5} prefix="$" />
        <NumField label="FULL 30-day Price" value={inputs.full30Price} onChange={(v) => onChange({ full30Price: v })} min={0} step={0.5} prefix="$" />
        <NumField label="BASIC 365-day (monthly equiv.)" value={inputs.basic365Price} onChange={(v) => onChange({ basic365Price: v })} min={0} step={0.5} prefix="$" />
        <NumField label="FULL 365-day (monthly equiv.)" value={inputs.full365Price} onChange={(v) => onChange({ full365Price: v })} min={0} step={0.5} prefix="$" />
      </div>

      <SectionHeader title="Data Economics" />
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <NumField label="Avg Monthly Data Usage / Subscriber" value={inputs.avgDataUsageMB} onChange={(v) => onChange({ avgDataUsageMB: v })} min={0} step={512} suffix="MB" />
        <NumField label="Data Price (Retail) per GB" value={inputs.dataPricePerGB} onChange={(v) => onChange({ dataPricePerGB: v })} min={0} step={0.5} prefix="$" />
        <NumField label="Data Wholesale Cost per GB" value={inputs.dataWholesaleCostPerGB} onChange={(v) => onChange({ dataWholesaleCostPerGB: v })} min={0} step={0.5} prefix="$" />
      </div>
      <div className="rounded-lg bg-muted px-3 py-2 text-sm">
        Data Margin: <strong>{((1 - inputs.dataWholesaleCostPerGB / Math.max(0.01, inputs.dataPricePerGB)) * 100).toFixed(1)}%</strong>
        &nbsp;| Avg Revenue / Sub / Month: <strong>${((inputs.avgDataUsageMB / 1024) * inputs.dataPricePerGB).toFixed(2)}</strong>
      </div>

      <SectionHeader title="Membership Service Costs (COGS)" description="Wholesale cost per subscriber per month" />
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
        <NumField label="BASIC 30-day Cost" value={inputs.basic30Cost} onChange={(v) => onChange({ basic30Cost: v })} min={0} step={0.5} prefix="$" />
        <NumField label="FULL 30-day Cost" value={inputs.full30Cost} onChange={(v) => onChange({ full30Cost: v })} min={0} step={0.5} prefix="$" />
        <NumField label="BASIC 365-day Cost (monthly)" value={inputs.basic365Cost} onChange={(v) => onChange({ basic365Cost: v })} min={0} step={0.5} prefix="$" />
        <NumField label="FULL 365-day Cost (monthly)" value={inputs.full365Cost} onChange={(v) => onChange({ full365Cost: v })} min={0} step={0.5} prefix="$" />
      </div>

      <SectionHeader title="VAS / Marketplace" description="Value-added services and e-commerce revenue streams" />
      {[
        { key: "hardware", label: "Hardware / Accessories", rateKey: "hardwarePurchaseRatePct", revKey: "hardwareAvgRevenue", marginKey: "hardwareMarginPct" },
        { key: "thirdPartySub", label: "3rd Party Subscriptions (Insurance/VPN/Other)", rateKey: "thirdPartySubRatePct", revKey: "thirdPartySubAvgRevenue", marginKey: "thirdPartySubMarginPct" },
        { key: "repair", label: "Device Repair", rateKey: "repairPurchaseRatePct", revKey: "repairAvgRevenue", marginKey: "repairMarginPct" },
        { key: "tradeIn", label: "Trade-in", rateKey: "tradeInRatePct", revKey: "tradeInAvgRevenue", marginKey: "tradeInMarginPct" },
        { key: "p2pUpgrade", label: "P2P / Upgrade", rateKey: "p2pUpgradeRatePct", revKey: "p2pUpgradeAvgRevenue", marginKey: "p2pUpgradeMarginPct" },
      ].map((vas) => (
        <div key={vas.key} className="rounded-lg border p-3 space-y-2">
          <p className="font-medium text-sm">{vas.label}</p>
          <div className="grid grid-cols-3 gap-3">
            <NumField label="Monthly Take-up %" value={(inputs as any)[vas.rateKey]} onChange={(v) => onChange({ [vas.rateKey]: v } as any)} min={0} max={100} step={0.1} suffix="%" />
            <NumField label="Avg Revenue" value={(inputs as any)[vas.revKey]} onChange={(v) => onChange({ [vas.revKey]: v } as any)} min={0} step={1} prefix="$" />
            <NumField label="Margin %" value={(inputs as any)[vas.marginKey]} onChange={(v) => onChange({ [vas.marginKey]: v } as any)} min={0} max={100} step={0.5} suffix="%" />
          </div>
        </div>
      ))}
    </div>
  );
}

// ----- Tab 4: Costs & Operations -----
function CostsTab({ inputs, onChange }: { inputs: BusinessPlanInputs; onChange: (patch: Partial<BusinessPlanInputs>) => void }) {
  return (
    <div className="space-y-6 p-4">
      <SectionHeader title="Platform & Per-User Costs" />
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-4">
        <NumField label="Platform Cost / Member / Month" value={inputs.platformCostPerMember} onChange={(v) => onChange({ platformCostPerMember: v })} min={0} step={0.1} prefix="$" />
        <NumField label="Software & Support / Wireless Sub / Month" value={inputs.softwareSupportCostPerSubscriber} onChange={(v) => onChange({ softwareSupportCostPerSubscriber: v })} min={0} step={0.1} prefix="$" />
        <NumField label="Support & Other / Wireless Sub / Month" value={inputs.supportOtherCostPerSubscriber} onChange={(v) => onChange({ supportOtherCostPerSubscriber: v })} min={0} step={0.1} prefix="$" />
        <NumField label="Host Network Cost / Wireless Sub / Month" value={inputs.hostNetworkCostPerSub} onChange={(v) => onChange({ hostNetworkCostPerSub: v })} min={0} step={0.5} prefix="$" />
        <NumField label="Payment Processing Fee" value={inputs.paymentProcessingFeePct} onChange={(v) => onChange({ paymentProcessingFeePct: v })} min={0} max={10} step={0.1} suffix="%" hint="% of total revenue" />
      </div>

      <SectionHeader title="Acquisition Costs" />
      <div className="grid grid-cols-2 gap-4">
        <NumField label="Acquisition Cost / Wireless Subscriber" value={inputs.acquisitionCostPerSubscriber} onChange={(v) => onChange({ acquisitionCostPerSubscriber: v })} min={0} step={1} prefix="$" />
        <NumField label="Acquisition Cost / Member / App User" value={inputs.acquisitionCostPerMember} onChange={(v) => onChange({ acquisitionCostPerMember: v })} min={0} step={1} prefix="$" />
      </div>

      <SectionHeader title="Employee Costs by Stage (Monthly)" />
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
        {inputs.stages.map((stage, i) => (
          <NumField
            key={i}
            label={`${stage.name} (Stage ${i})`}
            value={inputs.employeeOpexByStage[i] || 0}
            onChange={(v) => {
              const arr = [...inputs.employeeOpexByStage];
              arr[i] = v;
              onChange({ employeeOpexByStage: arr });
            }}
            min={0} step={1000} prefix="$"
          />
        ))}
      </div>

      <SectionHeader title="Fixed Monthly OPEX" />
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-4">
        <NumField label="SAAS (Jira, Figma, etc.)" value={inputs.saasMonthly} onChange={(v) => onChange({ saasMonthly: v })} min={0} step={100} prefix="$" />
        <NumField label="Cloud (GCP/AWS)" value={inputs.cloudMonthly} onChange={(v) => onChange({ cloudMonthly: v })} min={0} step={100} prefix="$" />
        <NumField label="NLP/AI (LLM, Chat)" value={inputs.nlpAiMonthly} onChange={(v) => onChange({ nlpAiMonthly: v })} min={0} step={50} prefix="$" />
        <NumField label="Email / G-Suite" value={inputs.emailMonthly} onChange={(v) => onChange({ emailMonthly: v })} min={0} step={50} prefix="$" />
        <NumField label="Other Subscriptions" value={inputs.otherSubsMonthly} onChange={(v) => onChange({ otherSubsMonthly: v })} min={0} step={100} prefix="$" />
        <NumField label="PR & Brand Marketing" value={inputs.prMarketingMonthly} onChange={(v) => onChange({ prMarketingMonthly: v })} min={0} step={500} prefix="$" />
        <NumField label="Accounting" value={inputs.accountingMonthly} onChange={(v) => onChange({ accountingMonthly: v })} min={0} step={100} prefix="$" />
        <NumField label="External Legal" value={inputs.externalLegalMonthly} onChange={(v) => onChange({ externalLegalMonthly: v })} min={0} step={100} prefix="$" />
        <NumField label="Office Rent" value={inputs.officeRentMonthly} onChange={(v) => onChange({ officeRentMonthly: v })} min={0} step={100} prefix="$" />
        <NumField label="Other Office / Travel / Misc" value={inputs.otherOfficeMonthly} onChange={(v) => onChange({ otherOfficeMonthly: v })} min={0} step={100} prefix="$" />
        <NumField label="One-time Employee Setup (Month 1)" value={inputs.oneTimeEmployeeSetupCost} onChange={(v) => onChange({ oneTimeEmployeeSetupCost: v })} min={0} step={500} prefix="$" />
      </div>
    </div>
  );
}

// ----- Tab 5: Investment & CAPEX -----
function InvestmentTab({ inputs, onChange }: { inputs: BusinessPlanInputs; onChange: (patch: Partial<BusinessPlanInputs>) => void }) {
  return (
    <div className="space-y-6 p-4">
      <SectionHeader title="Launch Investment" />
      <div className="grid grid-cols-2 gap-4">
        <NumField label="Minimum CAPEX to Launch" value={inputs.minimumCapexLaunch} onChange={(v) => onChange({ minimumCapexLaunch: v })} min={0} step={10000} prefix="$" />
      </div>

      <SectionHeader title="Software Development CAPEX by Stage" description="One-time development cost per stage (paid in the first month of that stage)" />
      {inputs.stages.map((stage, i) => (
        <div key={i} className="rounded-lg border p-3 space-y-2">
          <p className="font-medium text-sm">{stage.name} (Stage {i})</p>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            {(["frontend", "backend", "sim", "other"] as const).map((field) => (
              <NumField
                key={field}
                label={field.charAt(0).toUpperCase() + field.slice(1) + " Dev"}
                value={inputs.capexByStage[i]?.[field] || 0}
                onChange={(v) => {
                  const arr = [...inputs.capexByStage];
                  if (!arr[i]) arr[i] = { frontend: 0, backend: 0, sim: 0, other: 0 };
                  arr[i] = { ...arr[i], [field]: v };
                  onChange({ capexByStage: arr });
                }}
                min={0} step={5000} prefix="$"
              />
            ))}
          </div>
          <p className="text-xs text-muted-foreground">
            Stage {i} total: <strong>{fmtM((inputs.capexByStage[i]?.frontend || 0) + (inputs.capexByStage[i]?.backend || 0) + (inputs.capexByStage[i]?.sim || 0) + (inputs.capexByStage[i]?.other || 0))}</strong>
          </p>
        </div>
      ))}

      <SectionHeader title="Funding Structure" />
      <div className="grid grid-cols-2 gap-4">
        <NumField label="Debt at BOP" value={inputs.debtAtBOP} onChange={(v) => onChange({ debtAtBOP: v })} min={0} step={10000} prefix="$" />
        <NumField label="Equity / Founders Investment" value={inputs.equityFounders} onChange={(v) => onChange({ equityFounders: v })} min={0} step={10000} prefix="$" />
      </div>

      <SectionHeader title="Valuation Assumptions" />
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
        <NumField label="Tax Rate" value={inputs.taxRate} onChange={(v) => onChange({ taxRate: v })} min={0} max={60} step={0.5} suffix="%" />
        <NumField label="Discount Rate (WACC)" value={inputs.discountRate} onChange={(v) => onChange({ discountRate: v })} min={0} max={40} step={0.5} suffix="%" />
        <NumField label="Perpetual Growth Rate" value={inputs.perpetualGrowthRate} onChange={(v) => onChange({ perpetualGrowthRate: v })} min={0} max={10} step={0.25} suffix="%" />
        <NumField label="EV/EBITDA Exit Multiple" value={inputs.evEbitdaMultiple} onChange={(v) => onChange({ evEbitdaMultiple: v })} min={1} max={30} step={0.5} suffix="×" />
      </div>
    </div>
  );
}

// ----- Analysis: KPI Overview -----
function KpiOverview({ results }: { results: ReturnType<typeof runBusinessPlanEngine> }) {
  const base = results.base;
  const opt = results.optimistic;
  const pess = results.pessimistic;
  if (!base) return <div className="p-8 text-center text-muted-foreground">Enable Base scenario to see KPIs.</div>;

  const lastAnnual = base.annual[base.annual.length - 1];

  const kpiCards = [
    { label: "Total Revenue (Final Year)", value: fmtM(lastAnnual?.totalRevenue || 0), icon: DollarSign, color: "text-blue-500" },
    { label: "EBITDA Margin (Final Year)", value: fmtPct(lastAnnual?.ebitdaMarginPct || 0), icon: TrendingUp, color: "text-green-500" },
    { label: "Wireless Subs (EoY)", value: fmt(lastAnnual?.wirelessSubsEoY || 0), icon: Users, color: "text-purple-500" },
    { label: "Gross Margin (Final Year)", value: fmtPct(lastAnnual?.totalGrossMarginPct || 0), icon: BarChart3, color: "text-orange-500" },
    { label: "Cumulative FCF", value: fmtM(base.valuation.totalCapexInvested > 0 ? (base.monthly[base.monthly.length - 1]?.cumulativeFCF || 0) : 0), icon: Activity, color: "text-cyan-500" },
    { label: "Break-even Month", value: base.valuation.breakEvenMonth ? `Month ${base.valuation.breakEvenMonth}` : "N/A", icon: Zap, color: "text-yellow-500" },
  ];

  const annualRevenueData = base.annual.map((a, i) => ({
    year: `Y${a.year}`,
    base: Math.round(a.totalRevenue),
    optimistic: opt?.annual[i]?.totalRevenue ? Math.round(opt.annual[i].totalRevenue) : null,
    pessimistic: pess?.annual[i]?.totalRevenue ? Math.round(pess.annual[i].totalRevenue) : null,
  }));

  return (
    <div className="space-y-6 p-4">
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-4">
        {kpiCards.map((k) => (
          <Card key={k.label}>
            <CardContent className="pt-4 pb-3">
              <div className="flex items-center gap-2 mb-1">
                <k.icon className={`h-4 w-4 ${k.color}`} />
                <span className="text-xs text-muted-foreground">{k.label}</span>
              </div>
              <p className="text-2xl font-bold">{k.value}</p>
            </CardContent>
          </Card>
        ))}
      </div>

      <Card>
        <CardHeader><CardTitle className="text-sm">Revenue by Year — All Scenarios</CardTitle></CardHeader>
        <CardContent>
          <ResponsiveContainer width="100%" height={260}>
            <LineChart data={annualRevenueData}>
              <CartesianGrid strokeDasharray="3 3" className="opacity-30" />
              <XAxis dataKey="year" tick={{ fontSize: 12 }} />
              <YAxis tickFormatter={(v) => fmtM(v)} tick={{ fontSize: 11 }} />
              <Tooltip formatter={(v: number) => fmtM(v)} />
              <Legend />
              <Line type="monotone" dataKey="base" stroke={SCENARIO_COLORS.base} name="Base" strokeWidth={2} dot={false} />
              {opt && <Line type="monotone" dataKey="optimistic" stroke={SCENARIO_COLORS.optimistic} name="Optimistic" strokeWidth={2} dot={false} />}
              {pess && <Line type="monotone" dataKey="pessimistic" stroke={SCENARIO_COLORS.pessimistic} name="Pessimistic" strokeWidth={2} dot={false} />}
            </LineChart>
          </ResponsiveContainer>
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle className="text-sm">Annual KPI Summary — Base Case</CardTitle></CardHeader>
        <CardContent>
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Year</TableHead>
                  <TableHead className="text-right">Revenue</TableHead>
                  <TableHead className="text-right">Gross Margin</TableHead>
                  <TableHead className="text-right">EBITDA</TableHead>
                  <TableHead className="text-right">EBITDA Margin</TableHead>
                  <TableHead className="text-right">Wireless Subs</TableHead>
                  <TableHead className="text-right">Cum. FCF</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {base.annual.map((a) => (
                  <TableRow key={a.year}>
                    <TableCell>Year {a.year}</TableCell>
                    <TableCell className="text-right">{fmtM(a.totalRevenue)}</TableCell>
                    <TableCell className="text-right">{fmtPct(a.totalGrossMarginPct)}</TableCell>
                    <TableCell className={`text-right ${a.ebitda < 0 ? "text-red-500" : "text-green-600"}`}>{fmtM(a.ebitda)}</TableCell>
                    <TableCell className="text-right">{fmtPct(a.ebitdaMarginPct)}</TableCell>
                    <TableCell className="text-right">{fmt(a.wirelessSubsEoY)}</TableCell>
                    <TableCell className={`text-right ${a.cumulativeFCF < 0 ? "text-red-500" : "text-green-600"}`}>{fmtM(a.cumulativeFCF)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

// ----- Analysis: P&L Statement -----
function PLStatement({ results }: { results: ReturnType<typeof runBusinessPlanEngine> }) {
  const [view, setView] = useState<"monthly" | "annual">("annual");
  const [selectedYear, setSelectedYear] = useState(1);
  const base = results.base;
  if (!base) return <div className="p-8 text-center text-muted-foreground">Enable Base scenario to see P&L.</div>;

  const rows = view === "annual" ? base.annual.map((a) => ({
    period: `Year ${a.year}`,
    revenue: a.totalRevenue,
    membershipRev: a.membershipRevenue,
    dataRev: a.dataRevenue,
    vasRev: a.vasRevenue,
    cogs: a.totalCOGS,
    grossProfit: a.totalGrossProfit,
    grossMargin: a.totalGrossMarginPct,
    opex: a.totalOpex,
    ebitda: a.ebitda,
    ebitdaMargin: a.ebitdaMarginPct,
    capex: a.capex,
    fcf: a.fcf,
  })) : base.monthly.filter((m) => m.year === selectedYear).map((m) => ({
    period: m.date,
    revenue: m.totalRevenue,
    membershipRev: m.membershipRevenue,
    dataRev: m.dataRevenue,
    vasRev: m.vasRevenue,
    cogs: m.totalCOGS,
    grossProfit: m.totalGrossProfit,
    grossMargin: m.totalGrossMarginPct,
    opex: m.totalOpex,
    ebitda: m.ebitda,
    ebitdaMargin: m.ebitdaMarginPct,
    capex: m.capex,
    fcf: m.fcf,
  }));

  const chartData = rows.map((r) => ({
    period: r.period,
    Membership: Math.round(r.membershipRev),
    Data: Math.round(r.dataRev),
    VAS: Math.round(r.vasRev),
  }));

  const marginData = rows.map((r) => ({
    period: r.period,
    "Gross Margin": parseFloat(r.grossMargin.toFixed(1)),
    "EBITDA Margin": parseFloat(r.ebitdaMargin.toFixed(1)),
  }));

  return (
    <div className="space-y-6 p-4">
      <div className="flex items-center gap-3 flex-wrap">
        <div className="flex rounded-md border overflow-hidden">
          <button onClick={() => setView("annual")} className={`px-3 py-1.5 text-sm ${view === "annual" ? "bg-primary text-primary-foreground" : "hover:bg-muted"}`}>Annual</button>
          <button onClick={() => setView("monthly")} className={`px-3 py-1.5 text-sm ${view === "monthly" ? "bg-primary text-primary-foreground" : "hover:bg-muted"}`}>Monthly</button>
        </div>
        {view === "monthly" && (
          <Select value={String(selectedYear)} onValueChange={(v) => setSelectedYear(Number(v))}>
            <SelectTrigger className="h-8 w-28">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {base.annual.map((a) => (
                <SelectItem key={a.year} value={String(a.year)}>Year {a.year}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
      </div>

      <Card>
        <CardHeader><CardTitle className="text-sm">Revenue Mix</CardTitle></CardHeader>
        <CardContent>
          <ResponsiveContainer width="100%" height={220}>
            <BarChart data={chartData}>
              <CartesianGrid strokeDasharray="3 3" className="opacity-30" />
              <XAxis dataKey="period" tick={{ fontSize: 11 }} />
              <YAxis tickFormatter={(v) => fmtM(v)} tick={{ fontSize: 11 }} />
              <Tooltip formatter={(v: number) => fmtM(v)} />
              <Legend />
              <Bar dataKey="Membership" fill={CHART_COLORS[0]} stackId="r" />
              <Bar dataKey="Data" fill={CHART_COLORS[1]} stackId="r" />
              <Bar dataKey="VAS" fill={CHART_COLORS[2]} stackId="r" />
            </BarChart>
          </ResponsiveContainer>
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle className="text-sm">Margins Over Time</CardTitle></CardHeader>
        <CardContent>
          <ResponsiveContainer width="100%" height={200}>
            <LineChart data={marginData}>
              <CartesianGrid strokeDasharray="3 3" className="opacity-30" />
              <XAxis dataKey="period" tick={{ fontSize: 11 }} />
              <YAxis tickFormatter={(v) => `${v}%`} tick={{ fontSize: 11 }} />
              <Tooltip formatter={(v: number) => `${v.toFixed(1)}%`} />
              <Legend />
              <Line type="monotone" dataKey="Gross Margin" stroke={CHART_COLORS[0]} strokeWidth={2} dot={false} />
              <Line type="monotone" dataKey="EBITDA Margin" stroke={CHART_COLORS[3]} strokeWidth={2} dot={false} />
            </LineChart>
          </ResponsiveContainer>
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle className="text-sm">P&L Table</CardTitle></CardHeader>
        <CardContent>
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Period</TableHead>
                  <TableHead className="text-right">Revenue</TableHead>
                  <TableHead className="text-right">COGS</TableHead>
                  <TableHead className="text-right">Gross Profit</TableHead>
                  <TableHead className="text-right">GM%</TableHead>
                  <TableHead className="text-right">OPEX</TableHead>
                  <TableHead className="text-right">EBITDA</TableHead>
                  <TableHead className="text-right">EBITDA%</TableHead>
                  <TableHead className="text-right">CAPEX</TableHead>
                  <TableHead className="text-right">FCF</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((r) => (
                  <TableRow key={r.period}>
                    <TableCell className="font-medium text-sm">{r.period}</TableCell>
                    <TableCell className="text-right text-sm">{fmtM(r.revenue)}</TableCell>
                    <TableCell className="text-right text-sm text-red-500">{fmtM(r.cogs)}</TableCell>
                    <TableCell className="text-right text-sm">{fmtM(r.grossProfit)}</TableCell>
                    <TableCell className="text-right text-sm">{fmtPct(r.grossMargin)}</TableCell>
                    <TableCell className="text-right text-sm text-red-500">{fmtM(r.opex)}</TableCell>
                    <TableCell className={`text-right text-sm font-medium ${r.ebitda < 0 ? "text-red-500" : "text-green-600"}`}>{fmtM(r.ebitda)}</TableCell>
                    <TableCell className="text-right text-sm">{fmtPct(r.ebitdaMargin)}</TableCell>
                    <TableCell className="text-right text-sm">{fmtM(r.capex)}</TableCell>
                    <TableCell className={`text-right text-sm ${r.fcf < 0 ? "text-red-500" : "text-green-600"}`}>{fmtM(r.fcf)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

// ----- Analysis: Customers & Market -----
function CustomersMarket({ results }: { results: ReturnType<typeof runBusinessPlanEngine> }) {
  const base = results.base;
  const opt = results.optimistic;
  const pess = results.pessimistic;
  if (!base) return <div className="p-8 text-center text-muted-foreground">Enable Base scenario.</div>;

  const monthlyData = base.monthly.filter((_, i) => i % 3 === 0).map((m, i) => ({
    date: m.date,
    baseMembers: m.totalMembers,
    baseWireless: m.wirelessSubscribers,
    optWireless: opt?.monthly[m.month - 1]?.wirelessSubscribers ?? null,
    pessWireless: pess?.monthly[m.month - 1]?.wirelessSubscribers ?? null,
    netNew: m.grossNewWirelessSubs - m.wirelessChurners,
  }));

  return (
    <div className="space-y-6 p-4">
      <Card>
        <CardHeader><CardTitle className="text-sm">Total Members vs Wireless Subscribers (Base)</CardTitle></CardHeader>
        <CardContent>
          <ResponsiveContainer width="100%" height={250}>
            <AreaChart data={monthlyData}>
              <defs>
                <linearGradient id="totalMem" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor={CHART_COLORS[0]} stopOpacity={0.2} />
                  <stop offset="95%" stopColor={CHART_COLORS[0]} stopOpacity={0} />
                </linearGradient>
                <linearGradient id="wirelessSub" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor={CHART_COLORS[1]} stopOpacity={0.2} />
                  <stop offset="95%" stopColor={CHART_COLORS[1]} stopOpacity={0} />
                </linearGradient>
              </defs>
              <CartesianGrid strokeDasharray="3 3" className="opacity-30" />
              <XAxis dataKey="date" tick={{ fontSize: 10 }} interval={5} />
              <YAxis tickFormatter={(v) => fmt(v)} tick={{ fontSize: 11 }} />
              <Tooltip formatter={(v: number) => fmt(v)} />
              <Legend />
              <Area type="monotone" dataKey="baseMembers" stroke={CHART_COLORS[0]} fill="url(#totalMem)" name="Total Members" />
              <Area type="monotone" dataKey="baseWireless" stroke={CHART_COLORS[1]} fill="url(#wirelessSub)" name="Wireless Subs" />
            </AreaChart>
          </ResponsiveContainer>
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle className="text-sm">Wireless Subscribers — All Scenarios</CardTitle></CardHeader>
        <CardContent>
          <ResponsiveContainer width="100%" height={230}>
            <LineChart data={monthlyData}>
              <CartesianGrid strokeDasharray="3 3" className="opacity-30" />
              <XAxis dataKey="date" tick={{ fontSize: 10 }} interval={5} />
              <YAxis tickFormatter={(v) => fmt(v)} tick={{ fontSize: 11 }} />
              <Tooltip formatter={(v: number) => fmt(v)} />
              <Legend />
              <Line type="monotone" dataKey="baseWireless" stroke={SCENARIO_COLORS.base} name="Base" strokeWidth={2} dot={false} />
              {opt && <Line type="monotone" dataKey="optWireless" stroke={SCENARIO_COLORS.optimistic} name="Optimistic" strokeWidth={2} dot={false} />}
              {pess && <Line type="monotone" dataKey="pessWireless" stroke={SCENARIO_COLORS.pessimistic} name="Pessimistic" strokeWidth={2} dot={false} />}
            </LineChart>
          </ResponsiveContainer>
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle className="text-sm">Net New Wireless Subscribers / Quarter</CardTitle></CardHeader>
        <CardContent>
          <ResponsiveContainer width="100%" height={200}>
            <BarChart data={monthlyData}>
              <CartesianGrid strokeDasharray="3 3" className="opacity-30" />
              <XAxis dataKey="date" tick={{ fontSize: 10 }} interval={5} />
              <YAxis tick={{ fontSize: 11 }} />
              <Tooltip />
              <Bar dataKey="netNew" name="Net New Wireless" fill={CHART_COLORS[0]} />
              <ReferenceLine y={0} stroke="#888" />
            </BarChart>
          </ResponsiveContainer>
        </CardContent>
      </Card>
    </div>
  );
}

// ----- Analysis: Revenue Analysis -----
function RevenueAnalysis({ results }: { results: ReturnType<typeof runBusinessPlanEngine> }) {
  const base = results.base;
  if (!base) return <div className="p-8 text-center text-muted-foreground">Enable Base scenario.</div>;

  const [selectedYear, setSelectedYear] = useState(base.annual.length);
  const annualRow = base.annual.find((a) => a.year === selectedYear) || base.annual[base.annual.length - 1];

  const pieData = [
    { name: "Membership", value: Math.round(annualRow.membershipRevenue) },
    { name: "Data", value: Math.round(annualRow.dataRevenue) },
    { name: "VAS", value: Math.round(annualRow.vasRevenue) },
  ].filter((d) => d.value > 0);

  const arpuData = base.monthly.filter((_, i) => i % 2 === 0).map((m) => ({
    date: m.date,
    wirelessARPU: parseFloat(m.wirelessARPU.toFixed(2)),
    dataARPU: parseFloat(m.dataARPU.toFixed(2)),
  }));

  return (
    <div className="space-y-6 p-4">
      <div className="flex items-center gap-2">
        <Label>Select Year for Revenue Split:</Label>
        <Select value={String(selectedYear)} onValueChange={(v) => setSelectedYear(Number(v))}>
          <SelectTrigger className="h-8 w-28">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {base.annual.map((a) => (
              <SelectItem key={a.year} value={String(a.year)}>Year {a.year}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <Card>
          <CardHeader><CardTitle className="text-sm">Revenue Split — Year {selectedYear}</CardTitle></CardHeader>
          <CardContent>
            <ResponsiveContainer width="100%" height={220}>
              <PieChart>
                <Pie data={pieData} cx="50%" cy="50%" outerRadius={80} dataKey="value" label={({ name, percent }) => `${name}: ${(percent * 100).toFixed(0)}%`}>
                  {pieData.map((_, i) => (
                    <Cell key={i} fill={CHART_COLORS[i]} />
                  ))}
                </Pie>
                <Tooltip formatter={(v: number) => fmtM(v)} />
              </PieChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle className="text-sm">Revenue by Year</CardTitle></CardHeader>
          <CardContent>
            <ResponsiveContainer width="100%" height={220}>
              <BarChart data={base.annual.map((a) => ({ year: `Y${a.year}`, Membership: Math.round(a.membershipRevenue), Data: Math.round(a.dataRevenue), VAS: Math.round(a.vasRevenue) }))}>
                <CartesianGrid strokeDasharray="3 3" className="opacity-30" />
                <XAxis dataKey="year" tick={{ fontSize: 12 }} />
                <YAxis tickFormatter={(v) => fmtM(v)} tick={{ fontSize: 11 }} />
                <Tooltip formatter={(v: number) => fmtM(v)} />
                <Legend />
                <Bar dataKey="Membership" fill={CHART_COLORS[0]} stackId="r" />
                <Bar dataKey="Data" fill={CHART_COLORS[1]} stackId="r" />
                <Bar dataKey="VAS" fill={CHART_COLORS[2]} stackId="r" />
              </BarChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader><CardTitle className="text-sm">ARPU Trend (Wireless + Data)</CardTitle></CardHeader>
        <CardContent>
          <ResponsiveContainer width="100%" height={200}>
            <LineChart data={arpuData}>
              <CartesianGrid strokeDasharray="3 3" className="opacity-30" />
              <XAxis dataKey="date" tick={{ fontSize: 10 }} interval={5} />
              <YAxis tickFormatter={(v) => `$${v}`} tick={{ fontSize: 11 }} />
              <Tooltip formatter={(v: number) => `$${v.toFixed(2)}`} />
              <Legend />
              <Line type="monotone" dataKey="wirelessARPU" stroke={CHART_COLORS[0]} name="Wireless ARPU" strokeWidth={2} dot={false} />
              <Line type="monotone" dataKey="dataARPU" stroke={CHART_COLORS[1]} name="Data ARPU" strokeWidth={2} dot={false} />
            </LineChart>
          </ResponsiveContainer>
        </CardContent>
      </Card>
    </div>
  );
}

// ----- Analysis: Cash Flow & EBITDA -----
function CashFlowEbitda({ results }: { results: ReturnType<typeof runBusinessPlanEngine> }) {
  const base = results.base;
  const opt = results.optimistic;
  const pess = results.pessimistic;
  if (!base) return <div className="p-8 text-center text-muted-foreground">Enable Base scenario.</div>;

  const fcfData = base.monthly.filter((_, i) => i % 2 === 0).map((m) => ({
    date: m.date,
    baseFCF: Math.round(m.cumulativeFCF),
    optFCF: opt ? Math.round(opt.monthly[m.month - 1]?.cumulativeFCF || 0) : null,
    pessFCF: pess ? Math.round(pess.monthly[m.month - 1]?.cumulativeFCF || 0) : null,
  }));

  const annualData = base.annual.map((a) => ({
    year: `Y${a.year}`,
    EBITDA: Math.round(a.ebitda),
    CAPEX: -Math.round(a.capex),
    OPEX: -Math.round(a.totalOpex),
  }));

  return (
    <div className="space-y-6 p-4">
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <Card>
          <CardContent className="pt-4">
            <p className="text-xs text-muted-foreground">Total CAPEX Invested</p>
            <p className="text-xl font-bold">{fmtM(base.valuation.totalCapexInvested)}</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-4">
            <p className="text-xs text-muted-foreground">Max Cash Burn</p>
            <p className="text-xl font-bold text-red-500">{fmtM(base.valuation.maxCashBurn)}</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-4">
            <p className="text-xs text-muted-foreground">Payback Month (Cum. FCF ≥ 0)</p>
            <p className="text-xl font-bold">{base.valuation.paybackMonth ? `Month ${base.valuation.paybackMonth}` : "N/A"}</p>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader><CardTitle className="text-sm">Cumulative FCF — All Scenarios</CardTitle></CardHeader>
        <CardContent>
          <ResponsiveContainer width="100%" height={250}>
            <LineChart data={fcfData}>
              <CartesianGrid strokeDasharray="3 3" className="opacity-30" />
              <XAxis dataKey="date" tick={{ fontSize: 10 }} interval={5} />
              <YAxis tickFormatter={(v) => fmtM(v)} tick={{ fontSize: 11 }} />
              <Tooltip formatter={(v: number) => fmtM(v)} />
              <Legend />
              <ReferenceLine y={0} stroke="#888" strokeDasharray="4 4" />
              <Line type="monotone" dataKey="baseFCF" stroke={SCENARIO_COLORS.base} name="Base" strokeWidth={2} dot={false} />
              {opt && <Line type="monotone" dataKey="optFCF" stroke={SCENARIO_COLORS.optimistic} name="Optimistic" strokeWidth={2} dot={false} />}
              {pess && <Line type="monotone" dataKey="pessFCF" stroke={SCENARIO_COLORS.pessimistic} name="Pessimistic" strokeWidth={2} dot={false} />}
            </LineChart>
          </ResponsiveContainer>
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle className="text-sm">Annual EBITDA vs. OPEX vs. CAPEX</CardTitle></CardHeader>
        <CardContent>
          <ResponsiveContainer width="100%" height={230}>
            <BarChart data={annualData}>
              <CartesianGrid strokeDasharray="3 3" className="opacity-30" />
              <XAxis dataKey="year" tick={{ fontSize: 12 }} />
              <YAxis tickFormatter={(v) => fmtM(v)} tick={{ fontSize: 11 }} />
              <Tooltip formatter={(v: number) => fmtM(v)} />
              <Legend />
              <Bar dataKey="EBITDA" fill={CHART_COLORS[1]} />
              <Bar dataKey="OPEX" fill={CHART_COLORS[3]} />
              <Bar dataKey="CAPEX" fill={CHART_COLORS[2]} />
              <ReferenceLine y={0} stroke="#888" />
            </BarChart>
          </ResponsiveContainer>
        </CardContent>
      </Card>
    </div>
  );
}

// ----- Analysis: Valuation -----
function ValuationSummaryView({ results, inputs }: { results: ReturnType<typeof runBusinessPlanEngine>; inputs: BusinessPlanInputs }) {
  const base = results.base;
  const opt = results.optimistic;
  const pess = results.pessimistic;
  if (!base) return <div className="p-8 text-center text-muted-foreground">Enable Base scenario.</div>;

  const discountRates = [8, 10, 12, 14, 16];
  const growthRates = [1, 2, 3, 4, 5];
  const terminalEBITDA = base.valuation.terminalEBITDA;

  const sensitivityData = discountRates.map((dr) => {
    const row: Record<string, any> = { discountRate: `${dr}%` };
    growthRates.forEach((gr) => {
      const tv = terminalEBITDA * (1 + gr / 100) /
        Math.max(0.001, (dr / 100) - (gr / 100)) /
        Math.pow(1 + dr / 100, inputs.yearsOfOperation);
      row[`g${gr}`] = Math.round(tv / 1000) * 1000;
    });
    return row;
  });

  const valuationRows = [
    { label: "Base Case", v: base.valuation },
    ...(opt ? [{ label: "Optimistic", v: opt.valuation }] : []),
    ...(pess ? [{ label: "Pessimistic", v: pess.valuation }] : []),
  ];

  return (
    <div className="space-y-6 p-4">
      <Card>
        <CardHeader>
          <CardTitle className="text-sm">Valuation Summary</CardTitle>
          <CardDescription>Based on terminal year EBITDA and DCF analysis</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Scenario</TableHead>
                  <TableHead className="text-right">Terminal EBITDA</TableHead>
                  <TableHead className="text-right">EV/EBITDA Value</TableHead>
                  <TableHead className="text-right">DCF Terminal Value</TableHead>
                  <TableHead className="text-right">Enterprise Value</TableHead>
                  <TableHead className="text-right">Equity Value</TableHead>
                  <TableHead className="text-right">Break-even Month</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {valuationRows.map((r) => (
                  <TableRow key={r.label}>
                    <TableCell className="font-medium">{r.label}</TableCell>
                    <TableCell className="text-right">{fmtM(r.v.terminalEBITDA)}</TableCell>
                    <TableCell className="text-right">{fmtM(r.v.evEbitdaValue)}</TableCell>
                    <TableCell className="text-right">{fmtM(r.v.dcfTerminalValue)}</TableCell>
                    <TableCell className="text-right">{fmtM(r.v.totalEV)}</TableCell>
                    <TableCell className="text-right text-green-600 font-medium">{fmtM(r.v.equityValue)}</TableCell>
                    <TableCell className="text-right">{r.v.breakEvenMonth ? `Month ${r.v.breakEvenMonth}` : "N/A"}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-sm">DCF Sensitivity — Terminal Value ($)</CardTitle>
          <CardDescription>Rows = Discount Rate, Columns = Perpetual Growth Rate</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Discount Rate \ Growth</TableHead>
                  {growthRates.map((g) => <TableHead key={g} className="text-right">g={g}%</TableHead>)}
                </TableRow>
              </TableHeader>
              <TableBody>
                {sensitivityData.map((row) => (
                  <TableRow key={row.discountRate}>
                    <TableCell className="font-medium">{row.discountRate}</TableCell>
                    {growthRates.map((g) => (
                      <TableCell key={g} className={`text-right text-sm ${row[`g${g}`] === Math.round(base.valuation.dcfTerminalValue / 1000) * 1000 ? "bg-primary/10 font-semibold" : ""}`}>
                        {fmtM(row[`g${g}`])}
                      </TableCell>
                    ))}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

// ----- Analysis: Scenario Comparison -----
function ScenarioComparison({ results }: { results: ReturnType<typeof runBusinessPlanEngine> }) {
  const base = results.base;
  const opt = results.optimistic;
  const pess = results.pessimistic;
  if (!base) return <div className="p-8 text-center text-muted-foreground">Enable Base scenario.</div>;

  const compData = base.annual.map((a, i) => {
    const oa = opt?.annual[i];
    const pa = pess?.annual[i];
    return {
      year: `Y${a.year}`,
      baseRev: a.totalRevenue,
      optRev: oa?.totalRevenue ?? null,
      pessRev: pa?.totalRevenue ?? null,
      baseEbitda: a.ebitda,
      optEbitda: oa?.ebitda ?? null,
      pessEbitda: pa?.ebitda ?? null,
      baseSubs: a.wirelessSubsEoY,
      optSubs: oa?.wirelessSubsEoY ?? null,
      pessSubs: pa?.wirelessSubsEoY ?? null,
    };
  });

  return (
    <div className="space-y-6 p-4">
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <Card>
          <CardHeader><CardTitle className="text-sm">Revenue — All Scenarios</CardTitle></CardHeader>
          <CardContent>
            <ResponsiveContainer width="100%" height={220}>
              <LineChart data={compData}>
                <CartesianGrid strokeDasharray="3 3" className="opacity-30" />
                <XAxis dataKey="year" tick={{ fontSize: 12 }} />
                <YAxis tickFormatter={(v) => fmtM(v)} tick={{ fontSize: 11 }} />
                <Tooltip formatter={(v: number) => fmtM(v)} />
                <Legend />
                <Line type="monotone" dataKey="baseRev" stroke={SCENARIO_COLORS.base} name="Base" strokeWidth={2} />
                {opt && <Line type="monotone" dataKey="optRev" stroke={SCENARIO_COLORS.optimistic} name="Optimistic" strokeWidth={2} />}
                {pess && <Line type="monotone" dataKey="pessRev" stroke={SCENARIO_COLORS.pessimistic} name="Pessimistic" strokeWidth={2} />}
              </LineChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle className="text-sm">EBITDA — All Scenarios</CardTitle></CardHeader>
          <CardContent>
            <ResponsiveContainer width="100%" height={220}>
              <LineChart data={compData}>
                <CartesianGrid strokeDasharray="3 3" className="opacity-30" />
                <XAxis dataKey="year" tick={{ fontSize: 12 }} />
                <YAxis tickFormatter={(v) => fmtM(v)} tick={{ fontSize: 11 }} />
                <Tooltip formatter={(v: number) => fmtM(v)} />
                <Legend />
                <ReferenceLine y={0} stroke="#888" strokeDasharray="4 4" />
                <Line type="monotone" dataKey="baseEbitda" stroke={SCENARIO_COLORS.base} name="Base" strokeWidth={2} />
                {opt && <Line type="monotone" dataKey="optEbitda" stroke={SCENARIO_COLORS.optimistic} name="Optimistic" strokeWidth={2} />}
                {pess && <Line type="monotone" dataKey="pessEbitda" stroke={SCENARIO_COLORS.pessimistic} name="Pessimistic" strokeWidth={2} />}
              </LineChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader><CardTitle className="text-sm">Annual Comparison Table</CardTitle></CardHeader>
        <CardContent>
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Year</TableHead>
                  <TableHead className="text-right" colSpan={3}>Revenue</TableHead>
                  <TableHead className="text-right" colSpan={3}>EBITDA</TableHead>
                  <TableHead className="text-right" colSpan={3}>Wireless Subs</TableHead>
                </TableRow>
                <TableRow>
                  <TableHead />
                  <TableHead className="text-right text-blue-600">Base</TableHead>
                  <TableHead className="text-right text-green-600">Opt.</TableHead>
                  <TableHead className="text-right text-red-500">Pess.</TableHead>
                  <TableHead className="text-right text-blue-600">Base</TableHead>
                  <TableHead className="text-right text-green-600">Opt.</TableHead>
                  <TableHead className="text-right text-red-500">Pess.</TableHead>
                  <TableHead className="text-right text-blue-600">Base</TableHead>
                  <TableHead className="text-right text-green-600">Opt.</TableHead>
                  <TableHead className="text-right text-red-500">Pess.</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {compData.map((r) => (
                  <TableRow key={r.year}>
                    <TableCell className="font-medium">{r.year}</TableCell>
                    <TableCell className="text-right text-sm">{fmtM(r.baseRev)}</TableCell>
                    <TableCell className="text-right text-sm">{r.optRev !== null ? fmtM(r.optRev) : "—"}</TableCell>
                    <TableCell className="text-right text-sm">{r.pessRev !== null ? fmtM(r.pessRev) : "—"}</TableCell>
                    <TableCell className={`text-right text-sm ${r.baseEbitda < 0 ? "text-red-500" : "text-green-600"}`}>{fmtM(r.baseEbitda)}</TableCell>
                    <TableCell className={`text-right text-sm ${(r.optEbitda ?? 0) < 0 ? "text-red-500" : "text-green-600"}`}>{r.optEbitda !== null ? fmtM(r.optEbitda) : "—"}</TableCell>
                    <TableCell className={`text-right text-sm ${(r.pessEbitda ?? 0) < 0 ? "text-red-500" : "text-green-600"}`}>{r.pessEbitda !== null ? fmtM(r.pessEbitda) : "—"}</TableCell>
                    <TableCell className="text-right text-sm">{fmt(r.baseSubs)}</TableCell>
                    <TableCell className="text-right text-sm">{r.optSubs !== null ? fmt(r.optSubs) : "—"}</TableCell>
                    <TableCell className="text-right text-sm">{r.pessSubs !== null ? fmt(r.pessSubs) : "—"}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

// ----- Analysis: Monthly Detail -----
function MonthlyDetail({ results }: { results: ReturnType<typeof runBusinessPlanEngine> }) {
  const base = results.base;
  if (!base) return <div className="p-8 text-center text-muted-foreground">Enable Base scenario.</div>;

  const [selectedYear, setSelectedYear] = useState(1);
  const rows = base.monthly.filter((m) => m.year === selectedYear);

  return (
    <div className="space-y-4 p-4">
      <div className="flex items-center gap-2">
        <Label>Year:</Label>
        <Select value={String(selectedYear)} onValueChange={(v) => setSelectedYear(Number(v))}>
          <SelectTrigger className="h-8 w-28">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {base.annual.map((a) => (
              <SelectItem key={a.year} value={String(a.year)}>Year {a.year}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div className="overflow-x-auto rounded-lg border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Month</TableHead>
              <TableHead>Stage</TableHead>
              <TableHead className="text-right">Members</TableHead>
              <TableHead className="text-right">Wireless Subs</TableHead>
              <TableHead className="text-right">Revenue</TableHead>
              <TableHead className="text-right">COGS</TableHead>
              <TableHead className="text-right">Gross Profit</TableHead>
              <TableHead className="text-right">GM%</TableHead>
              <TableHead className="text-right">OPEX</TableHead>
              <TableHead className="text-right">EBITDA</TableHead>
              <TableHead className="text-right">CAPEX</TableHead>
              <TableHead className="text-right">FCF</TableHead>
              <TableHead className="text-right">Cum. FCF</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((m) => (
              <TableRow key={m.month}>
                <TableCell className="text-sm font-medium">{m.date}</TableCell>
                <TableCell><Badge variant="outline" className="text-xs">S{m.stage}</Badge></TableCell>
                <TableCell className="text-right text-sm">{fmt(m.totalMembers)}</TableCell>
                <TableCell className="text-right text-sm">{fmt(m.wirelessSubscribers)}</TableCell>
                <TableCell className="text-right text-sm">{fmtM(m.totalRevenue)}</TableCell>
                <TableCell className="text-right text-sm text-red-500">{fmtM(m.totalCOGS)}</TableCell>
                <TableCell className="text-right text-sm">{fmtM(m.totalGrossProfit)}</TableCell>
                <TableCell className="text-right text-sm">{fmtPct(m.totalGrossMarginPct)}</TableCell>
                <TableCell className="text-right text-sm text-red-500">{fmtM(m.totalOpex)}</TableCell>
                <TableCell className={`text-right text-sm font-medium ${m.ebitda < 0 ? "text-red-500" : "text-green-600"}`}>{fmtM(m.ebitda)}</TableCell>
                <TableCell className="text-right text-sm">{m.capex > 0 ? fmtM(m.capex) : "—"}</TableCell>
                <TableCell className={`text-right text-sm ${m.fcf < 0 ? "text-red-500" : "text-green-600"}`}>{fmtM(m.fcf)}</TableCell>
                <TableCell className={`text-right text-sm ${m.cumulativeFCF < 0 ? "text-red-500" : "text-green-600"}`}>{fmtM(m.cumulativeFCF)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}

// ----- Main Editor -----
export default function AdminBusinessPlanningEditor() {
  const { t } = useLanguage();
  const params = useParams<{ id: string; mode?: string }>();
  const [, navigate] = useLocation();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const isNew = params.id === "new";
  const parsedId = parseInt(params.id);
  const planId = isNew ? null : (isNaN(parsedId) ? null : parsedId);
  const isViewOnly = params.mode === "view";

  const [planName, setPlanName] = useState("New Business Plan");
  const [inputs, setInputs] = useState<BusinessPlanInputs>(() => getEmptyInputs());
  const [activeTab, setActiveTab] = useState("setup");
  const [analysisView, setAnalysisView] = useState("kpi");
  const [inputsCollapsed, setInputsCollapsed] = useState(true);
  const [organizationId, setOrganizationId] = useState<string | null>(null);
  const [brandId, setBrandId] = useState<string | null>(null);

  const { data: currentUser } = useQuery<User>({ queryKey: ["/api/auth/user"] });
  const isPartner = useIsPartnerView();
  // Both endpoints are partner-aware: a partner only ever sees their own org
  // and the brands inside it. Admin/owner see everything. Reusing the wnoc
  // pickers keeps the editor's data source consistent with the rest of the
  // partner UI.
  const { data: organizations = [] } = useQuery<Organization[]>({
    queryKey: ["/api/wnoc/organizations"],
  });
  const { data: brands = [] } = useQuery<Brand[]>({
    queryKey: ["/api/wnoc/brands"],
  });

  const { data: existingPlan, isLoading } = useQuery({
    queryKey: ["/api/business-plans", planId],
    enabled: !isNew && planId !== null,
  });

  useEffect(() => {
    if (existingPlan) {
      const p = existingPlan as any;
      setPlanName(p.name);
      if (p.inputs && Object.keys(p.inputs).length > 0) {
        setInputs({ ...getEmptyInputs(), ...p.inputs });
      }
      setOrganizationId(p.organizationId ?? null);
      setBrandId(p.brandId ?? null);
    }
  }, [existingPlan]);

  // For a partner, default a brand-new plan to their own org so the picker
  // and the eventual save payload agree. (The server force-stamps the org
  // anyway, but mirroring it on the client avoids a confusing empty value.)
  useEffect(() => {
    if (isNew && isPartner && !organizationId && currentUser?.organizationId) {
      setOrganizationId(currentUser.organizationId);
    }
  }, [isNew, isPartner, organizationId, currentUser?.organizationId]);

  const patchInputs = (patch: Partial<BusinessPlanInputs>) => {
    setInputs((prev) => ({ ...prev, ...patch }));
  };

  const handleLoadDefaults = (country: string) => {
    const defaults = getCountryDefaults(country);
    setInputs({ ...defaults, country });
  };

  const results = useMemo(() => {
    return runBusinessPlanEngine(inputs);
  }, [inputs]);

  const saveMutation = useMutation({
    mutationFn: async () => {
      const payload = {
        name: planName,
        country: inputs.country,
        launchMonth: inputs.launchMonth,
        yearsOfOperation: inputs.yearsOfOperation,
        inputs,
        scenarios: inputs.scenarios,
        organizationId,
        brandId,
      };
      if (isNew || planId === null) {
        return apiRequest("POST", "/api/business-plans", payload);
      }
      return apiRequest("PUT", `/api/business-plans/${planId}`, payload);
    },
    onSuccess: async (res) => {
      queryClient.invalidateQueries({ queryKey: ["/api/business-plans"] });
      toast({ title: "Plan saved", description: `"${planName}" has been saved.` });
      if (isNew || planId === null) {
        const data = await (res as Response).json();
        navigate(`/admin/business-planning/${data.id}`);
      }
    },
    onError: () => {
      toast({ title: "Error", description: "Failed to save the plan.", variant: "destructive" });
    },
  });

  if (!isNew && isLoading) {
    return (
      <div className="flex items-center justify-center h-screen text-muted-foreground">
        Loading plan...
      </div>
    );
  }

  const inputTabItems = [
    { id: "setup", label: "Setup", icon: Settings },
    { id: "market", label: "Market", icon: Globe },
    { id: "pricing", label: "Pricing", icon: DollarSign },
    { id: "costs", label: "Costs", icon: Building2 },
    { id: "investment", label: "Investment", icon: Layers },
  ];

  const analysisTabItems = [
    { id: "kpi", label: "KPI Overview" },
    { id: "pl", label: "P&L Statement" },
    { id: "customers", label: "Customers" },
    { id: "revenue", label: "Revenue" },
    { id: "cashflow", label: "Cash Flow" },
    { id: "valuation", label: "Valuation" },
    { id: "scenarios", label: "Scenarios" },
    { id: "monthly", label: "Monthly Detail" },
  ];

  return (
    <div className="min-h-screen bg-background flex flex-col">
      {/* Top nav */}
      <div className="border-b bg-card px-4 py-3 flex items-center justify-between shrink-0">
        <div className="flex items-center gap-2">
          <Link href="/admin/business-planning">
            <Button variant="ghost" size="sm">
              <ArrowLeft className="h-4 w-4 mr-1" /> Plans
            </Button>
          </Link>
          <ChevronRight className="h-4 w-4 text-muted-foreground" />
          <TrendingUp className="h-4 w-4 text-blue-500" />
          <Input
            value={planName}
            onChange={(e) => setPlanName(e.target.value)}
            className="h-7 text-sm font-medium border-0 bg-transparent px-1 focus-visible:ring-0 w-64"
            placeholder="Plan name..."
          />
          <Badge variant="outline" className="text-xs">
            {inputs.country} · {inputs.yearsOfOperation}Y · {inputs.launchMonth}
          </Badge>
        </div>
        <div className="flex items-center gap-2">
          <LanguageSelector />
          <ThemeToggle />
          {!isViewOnly && (
            <Button
              size="sm"
              onClick={() => saveMutation.mutate()}
              disabled={saveMutation.isPending}
              className="gap-1"
            >
              {saveMutation.isPending ? <RefreshCw className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
              Save
            </Button>
          )}
          <Button variant="outline" size="sm" className="gap-1" onClick={() => toast({ title: "Export", description: "PDF/Excel export coming soon." })}>
            <Download className="h-3.5 w-3.5" /> Export
          </Button>
        </div>
      </div>

      {/* Main content: side-by-side input tabs + analysis */}
      <div className="flex flex-1 overflow-hidden">
        {/* Left: Input panel */}
        <div
          className="border-r bg-card flex flex-col shrink-0 transition-all duration-300 ease-in-out overflow-hidden"
          style={{ width: inputsCollapsed || isViewOnly ? 40 : 480, minWidth: inputsCollapsed || isViewOnly ? 40 : 380, maxWidth: inputsCollapsed || isViewOnly ? 40 : 520 }}
        >
          {(inputsCollapsed || isViewOnly) ? (
            /* Collapsed strip */
            <div className="flex flex-col items-center pt-3 gap-3 h-full">
              <button
                onClick={() => setInputsCollapsed(false)}
                className="p-1.5 rounded hover:bg-accent transition-colors text-muted-foreground hover:text-foreground"
                title="Expand inputs"
              >
                <ChevronRight className="h-4 w-4" />
              </button>
              <span
                className="text-xs font-semibold uppercase tracking-widest text-muted-foreground select-none"
                style={{ writingMode: "vertical-rl", transform: "rotate(180deg)" }}
              >
                Inputs
              </span>
            </div>
          ) : (
            /* Expanded panel */
            <>
              <div className="px-4 pt-3 pb-2 flex items-center justify-between border-b">
                <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Inputs</p>
                <button
                  onClick={() => setInputsCollapsed(true)}
                  className="p-2 rounded-lg hover:bg-accent transition-colors text-muted-foreground hover:text-foreground"
                  title="Collapse inputs panel"
                >
                  <ChevronLeft className="h-5 w-5" />
                </button>
              </div>
              <div className="flex border-b px-2 gap-1 flex-wrap pb-0 mt-2">
                {inputTabItems.map((t) => (
                  <button
                    key={t.id}
                    onClick={() => setActiveTab(t.id)}
                    className={`flex items-center gap-1 px-2 py-1.5 text-xs rounded-t border-b-2 transition-colors ${activeTab === t.id ? "border-primary text-primary font-medium" : "border-transparent text-muted-foreground hover:text-foreground"}`}
                  >
                    <t.icon className="h-3 w-3" />
                    {t.label}
                  </button>
                ))}
              </div>
              <div className="flex-1 overflow-y-auto">
                {activeTab === "setup" && (
                  <SetupTab
                    inputs={inputs}
                    onChange={patchInputs}
                    onLoadDefaults={handleLoadDefaults}
                    planName={planName}
                    onPlanNameChange={setPlanName}
                    organizationId={organizationId}
                    brandId={brandId}
                    onOrganizationChange={setOrganizationId}
                    onBrandChange={setBrandId}
                    organizations={organizations}
                    brands={brands}
                    isPartner={isPartner}
                  />
                )}
                {activeTab === "market" && <MarketTab inputs={inputs} onChange={patchInputs} />}
                {activeTab === "pricing" && <PricingTab inputs={inputs} onChange={patchInputs} />}
                {activeTab === "costs" && <CostsTab inputs={inputs} onChange={patchInputs} />}
                {activeTab === "investment" && <InvestmentTab inputs={inputs} onChange={patchInputs} />}
              </div>
            </>
          )}
        </div>

        {/* Right: Analysis panel */}
        <div className="flex-1 flex flex-col overflow-y-auto min-w-0">
          <div className="px-4 pt-3 border-b bg-card">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground mb-2">Analysis Output</p>
            <div className="flex gap-1 flex-wrap pb-0">
              {analysisTabItems.map((t) => (
                <button
                  key={t.id}
                  onClick={() => setAnalysisView(t.id)}
                  className={`px-2.5 py-1.5 text-xs rounded-t border-b-2 transition-colors whitespace-nowrap ${analysisView === t.id ? "border-primary text-primary font-medium" : "border-transparent text-muted-foreground hover:text-foreground"}`}
                >
                  {t.label}
                </button>
              ))}
            </div>
          </div>
          <div className="flex-1 overflow-y-auto">
            {analysisView === "kpi" && <KpiOverview results={results} />}
            {analysisView === "pl" && <PLStatement results={results} />}
            {analysisView === "customers" && <CustomersMarket results={results} />}
            {analysisView === "revenue" && <RevenueAnalysis results={results} />}
            {analysisView === "cashflow" && <CashFlowEbitda results={results} />}
            {analysisView === "valuation" && <ValuationSummaryView results={results} inputs={inputs} />}
            {analysisView === "scenarios" && <ScenarioComparison results={results} />}
            {analysisView === "monthly" && <MonthlyDetail results={results} />}
          </div>
        </div>
      </div>
    </div>
  );
}
