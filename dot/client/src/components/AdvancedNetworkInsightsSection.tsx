import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Activity,
  ArrowDown,
  ArrowLeftRight,
  ArrowUp,
  BatteryCharging,
  Brain,
  CreditCard,
  Cpu,
  Gauge,
  Layers,
  Minus,
  Network,
  PhoneCall,
  Radar,
  ShieldAlert,
  Signal,
  Users,
  Wallet,
  Wifi,
} from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { MetricInfo } from "@/components/metric-info";

// ---------------------------------------------------------------------------
// Deterministic demo dataset, shaped like a future API response so the same
// structure can become the real /api/admin/brand-iq/advanced-insights contract.
// ---------------------------------------------------------------------------

export interface AdvancedNetworkInsightsResponse {
  demo: boolean;
  subscriberLines: {
    activeLines: { current: number; change: number; trend: number[] };
    activationSplit: Array<{ label: string; count: number }>;
    simInventory: Array<{ label: string; count: number }>;
    portActivity: {
      portIns: number;
      portInsChange: number;
      portOuts: number;
      portOutsChange: number;
      trend: Array<{ ins: number; outs: number }>;
    };
    lifecycleStages: Array<{ stage: string; pct: number }>;
  };
  usage: {
    data: { headline: string; change: number; trend: number[] };
    voice: { headline: string; change: number; trend: number[] };
    sms: { headline: string; change: number; trend: number[] };
    roaming: { headline: string; change: number; trend: number[] };
    hotspot: { headline: string; change: number; trend: number[] };
    sharedPool: { utilizationPct: number; change: number; poolLabel: string };
    booster: { headline: string; change: number; trend: number[] };
  };
  financial: {
    walletBalances: { total: string; avg: string; change: number };
    topUps: { count: number; volume: string; change: number; trend: number[] };
    renewals: { count: number; ratePct: number; change: number; trend: number[] };
    billingSuccess: { successPct: number; retryPct: number; failedPct: number };
  };
  operational: {
    activation: { successPct: number; failPct: number; trend: number[] };
    provisioning: Array<{ status: string; count: number }>;
    orders: Array<{ stage: string; count: number }>;
  };
  traffic: {
    labels: Array<{ label: string; sharePct: number; change: number }>;
    unmetered: { sharePct: number; apps: number; change: number };
    policyFlags: { fairUsage: number; qosThrottled: number; sponsoredData: number };
  };
  iot: {
    poolConsumptionPct: number;
    poolTrend: number[];
    devices: { active: number; inactive: number };
    health: Array<{ status: string; count: number }>;
    thresholds: { breached: number; warning: number };
  };
  predictive: {
    churnRisk: Array<{ band: string; pct: number }>;
    segments: Array<{ name: string; size: number; change: number }>;
    recommendations: Array<{ signal: string; count: number }>;
  };
}

export const demoAdvancedNetworkInsights: AdvancedNetworkInsightsResponse = {
  demo: true,
  subscriberLines: {
    activeLines: { current: 8420, change: 3.2, trend: [7810, 7905, 8010, 8120, 8195, 8290, 8420] },
    activationSplit: [
      { label: "Activated", count: 7890 },
      { label: "Pending activation", count: 530 },
    ],
    simInventory: [
      { label: "eSIM assigned", count: 5210 },
      { label: "eSIM available", count: 1840 },
      { label: "pSIM assigned", count: 3210 },
      { label: "pSIM available", count: 960 },
    ],
    portActivity: {
      portIns: 214,
      portInsChange: 8.1,
      portOuts: 96,
      portOutsChange: -4.5,
      trend: [
        { ins: 24, outs: 15 },
        { ins: 28, outs: 14 },
        { ins: 31, outs: 13 },
        { ins: 27, outs: 16 },
        { ins: 33, outs: 12 },
        { ins: 35, outs: 14 },
        { ins: 36, outs: 12 },
      ],
    },
    lifecycleStages: [
      { stage: "Onboarding", pct: 9 },
      { stage: "Active", pct: 64 },
      { stage: "Engaged heavy-use", pct: 12 },
      { stage: "At risk", pct: 8 },
      { stage: "Dormant", pct: 5 },
      { stage: "Churned (90d)", pct: 2 },
    ],
  },
  usage: {
    data: { headline: "512.4 TB", change: 6.8, trend: [61, 64, 68, 71, 74, 82, 92] },
    voice: { headline: "1.82M min", change: 1.9, trend: [244, 251, 249, 262, 266, 271, 279] },
    sms: { headline: "3.4M msgs", change: -2.3, trend: [520, 512, 498, 489, 481, 470, 462] },
    roaming: { headline: "18.6 TB", change: 12.4, trend: [2.1, 2.2, 2.4, 2.6, 2.7, 3.1, 3.5] },
    hotspot: { headline: "64.2 TB", change: 9.1, trend: [7.8, 8.1, 8.6, 9.0, 9.4, 10.2, 11.1] },
    sharedPool: { utilizationPct: 68.4, change: 4.6, poolLabel: "Family & team pools" },
    booster: { headline: "1,240 packs", change: 15.7, trend: [140, 152, 160, 171, 182, 205, 230] },
  },
  financial: {
    walletBalances: { total: "$412.8k", avg: "$49.02", change: 2.4 },
    topUps: { count: 3120, volume: "$186.4k", change: 7.9, trend: [380, 395, 410, 452, 470, 495, 518] },
    renewals: { count: 6480, ratePct: 92.6, change: 0.8, trend: [890, 902, 915, 921, 934, 948, 970] },
    billingSuccess: { successPct: 94.1, retryPct: 4.2, failedPct: 1.7 },
  },
  operational: {
    activation: { successPct: 96.8, failPct: 3.2, trend: [95.2, 95.6, 96.0, 95.8, 96.3, 96.5, 96.8] },
    provisioning: [
      { status: "Completed", count: 1180 },
      { status: "In progress", count: 86 },
      { status: "Awaiting eSIM download", count: 54 },
      { status: "Failed — retryable", count: 22 },
      { status: "Failed — needs review", count: 9 },
    ],
    orders: [
      { stage: "Received", count: 142 },
      { stage: "Validated", count: 128 },
      { stage: "Provisioning", count: 97 },
      { stage: "Shipped / delivered", count: 84 },
      { stage: "Completed", count: 1063 },
    ],
  },
  traffic: {
    labels: [
      { label: "VPN traffic", sharePct: 11.8, change: 3.4 },
      { label: "Hotspot traffic", sharePct: 9.6, change: 2.1 },
      { label: "Enterprise traffic", sharePct: 7.2, change: 0.9 },
      { label: "Unmetered / sponsored apps", sharePct: 5.4, change: 1.6 },
    ],
    unmetered: { sharePct: 5.4, apps: 14, change: 1.6 },
    policyFlags: { fairUsage: 38, qosThrottled: 21, sponsoredData: 14 },
  },
  iot: {
    poolConsumptionPct: 57.3,
    poolTrend: [41, 44, 47, 49, 52, 55, 57],
    devices: { active: 12480, inactive: 1830 },
    health: [
      { status: "Healthy", count: 11620 },
      { status: "Degraded", count: 610 },
      { status: "Offline", count: 250 },
    ],
    thresholds: { breached: 17, warning: 42 },
  },
  predictive: {
    churnRisk: [
      { band: "Low risk", pct: 71 },
      { band: "Medium risk", pct: 21 },
      { band: "High risk", pct: 8 },
    ],
    segments: [
      { name: "Heavy streamers", size: 1840, change: 6.2 },
      { name: "Frequent travelers", size: 920, change: 11.4 },
      { name: "Hotspot-first users", size: 610, change: 4.8 },
      { name: "Low-engagement lines", size: 480, change: -3.1 },
    ],
    recommendations: [
      { signal: "Booster pack candidates", count: 640 },
      { signal: "Roaming pack candidates", count: 385 },
      { signal: "Plan upgrade candidates", count: 512 },
    ],
  },
};

// ---------------------------------------------------------------------------
// Deterministic per-selection variation. Every (brand, period) pair maps to a
// stable seed so the demo numbers change meaningfully — but reproducibly —
// when the filters change.
// ---------------------------------------------------------------------------

export type AdvancedInsightsPeriod = "7d" | "30d" | "90d";

const ANI_PERIODS: Array<{ value: AdvancedInsightsPeriod; label: string; days: number }> = [
  { value: "7d", label: "7D", days: 7 },
  { value: "30d", label: "30D", days: 30 },
  { value: "90d", label: "90D", days: 90 },
];

function hashSeed(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function makeRng(seed: number): () => number {
  let s = seed || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    s >>>= 0;
    return s / 4294967296;
  };
}

interface VariationContext {
  rng: () => number;
  volumeFactor: number; // brand-size × window-length effect on totals
}

function varyCount(ctx: VariationContext, base: number): number {
  const jitter = 0.85 + ctx.rng() * 0.3;
  return Math.max(0, Math.round(base * ctx.volumeFactor * jitter));
}

function varyPct(ctx: VariationContext, base: number, spread = 6): number {
  const v = base + (ctx.rng() * 2 - 1) * spread;
  return Math.round(Math.max(0.1, Math.min(99.9, v)) * 10) / 10;
}

function varyChange(ctx: VariationContext, base: number, spread = 5): number {
  return Math.round((base + (ctx.rng() * 2 - 1) * spread) * 10) / 10;
}

function varyTrend(ctx: VariationContext, base: number[], scale = 1): number[] {
  return base.map((v) => Math.round(v * scale * (0.9 + ctx.rng() * 0.2) * 100) / 100);
}

function normalizePcts(values: number[]): number[] {
  const total = values.reduce((s, v) => s + v, 0) || 1;
  const scaled = values.map((v) => Math.round((v / total) * 100));
  const drift = 100 - scaled.reduce((s, v) => s + v, 0);
  scaled[0] += drift;
  return scaled;
}

function formatUnit(value: number, unit: string): string {
  const rounded = value >= 100 ? Math.round(value).toLocaleString() : (Math.round(value * 10) / 10).toLocaleString();
  return `${rounded} ${unit}`;
}

export function buildAdvancedNetworkInsights(brandKey: string, period: AdvancedInsightsPeriod): AdvancedNetworkInsightsResponse {
  const base = demoAdvancedNetworkInsights;
  const days = ANI_PERIODS.find((p) => p.value === period)?.days ?? 30;
  const seed = hashSeed(`ani|${brandKey}|${period}`);
  const rng = makeRng(seed);
  // Brand narrows the subscriber base; a longer window accumulates more volume.
  const brandFactor = brandKey === "all" ? 1 : 0.15 + makeRng(hashSeed(`brand|${brandKey}`))() * 0.45;
  const windowFactor = days / 30;
  const ctx: VariationContext = { rng, volumeFactor: brandFactor * windowFactor };
  const stockCtx: VariationContext = { rng, volumeFactor: brandFactor }; // snapshots don't grow with the window

  const lifecyclePcts = normalizePcts(base.subscriberLines.lifecycleStages.map((s) => s.pct * (0.7 + rng() * 0.6)));
  const churnPcts = normalizePcts(base.predictive.churnRisk.map((c) => c.pct * (0.7 + rng() * 0.6)));

  const dataTb = 512.4 * ctx.volumeFactor * (0.85 + rng() * 0.3);
  const voiceM = 1.82 * ctx.volumeFactor * (0.85 + rng() * 0.3);
  const smsM = 3.4 * ctx.volumeFactor * (0.85 + rng() * 0.3);
  const roamTb = 18.6 * ctx.volumeFactor * (0.85 + rng() * 0.3);
  const hotTb = 64.2 * ctx.volumeFactor * (0.85 + rng() * 0.3);
  const walletK = 412.8 * stockCtx.volumeFactor * (0.85 + rng() * 0.3);
  const topupK = 186.4 * ctx.volumeFactor * (0.85 + rng() * 0.3);

  return {
    demo: true,
    subscriberLines: {
      activeLines: {
        current: varyCount(stockCtx, base.subscriberLines.activeLines.current),
        change: varyChange(ctx, base.subscriberLines.activeLines.change),
        trend: varyTrend(ctx, base.subscriberLines.activeLines.trend, brandFactor),
      },
      activationSplit: base.subscriberLines.activationSplit.map((s) => ({ label: s.label, count: varyCount(stockCtx, s.count) })),
      simInventory: base.subscriberLines.simInventory.map((s) => ({ label: s.label, count: varyCount(stockCtx, s.count) })),
      portActivity: {
        portIns: varyCount(ctx, base.subscriberLines.portActivity.portIns),
        portInsChange: varyChange(ctx, base.subscriberLines.portActivity.portInsChange),
        portOuts: varyCount(ctx, base.subscriberLines.portActivity.portOuts),
        portOutsChange: varyChange(ctx, base.subscriberLines.portActivity.portOutsChange),
        trend: base.subscriberLines.portActivity.trend.map((t) => ({
          ins: Math.max(0, Math.round(t.ins * ctx.volumeFactor * (0.85 + rng() * 0.3))),
          outs: Math.max(0, Math.round(t.outs * ctx.volumeFactor * (0.85 + rng() * 0.3))),
        })),
      },
      lifecycleStages: base.subscriberLines.lifecycleStages.map((s, i) => ({ stage: s.stage, pct: lifecyclePcts[i] })),
    },
    usage: {
      data: { headline: formatUnit(dataTb, "TB"), change: varyChange(ctx, base.usage.data.change), trend: varyTrend(ctx, base.usage.data.trend) },
      voice: { headline: `${(Math.round(voiceM * 100) / 100).toLocaleString()}M min`, change: varyChange(ctx, base.usage.voice.change), trend: varyTrend(ctx, base.usage.voice.trend) },
      sms: { headline: `${(Math.round(smsM * 10) / 10).toLocaleString()}M msgs`, change: varyChange(ctx, base.usage.sms.change), trend: varyTrend(ctx, base.usage.sms.trend) },
      roaming: { headline: formatUnit(roamTb, "TB"), change: varyChange(ctx, base.usage.roaming.change), trend: varyTrend(ctx, base.usage.roaming.trend) },
      hotspot: { headline: formatUnit(hotTb, "TB"), change: varyChange(ctx, base.usage.hotspot.change), trend: varyTrend(ctx, base.usage.hotspot.trend) },
      sharedPool: {
        utilizationPct: varyPct(ctx, base.usage.sharedPool.utilizationPct),
        change: varyChange(ctx, base.usage.sharedPool.change),
        poolLabel: base.usage.sharedPool.poolLabel,
      },
      booster: {
        headline: `${varyCount(ctx, 1240).toLocaleString()} packs`,
        change: varyChange(ctx, base.usage.booster.change),
        trend: varyTrend(ctx, base.usage.booster.trend),
      },
    },
    financial: {
      walletBalances: {
        total: `$${(Math.round(walletK * 10) / 10).toLocaleString()}k`,
        avg: `$${(40 + rng() * 20).toFixed(2)}`,
        change: varyChange(ctx, base.financial.walletBalances.change, 3),
      },
      topUps: {
        count: varyCount(ctx, base.financial.topUps.count),
        volume: `$${(Math.round(topupK * 10) / 10).toLocaleString()}k`,
        change: varyChange(ctx, base.financial.topUps.change),
        trend: varyTrend(ctx, base.financial.topUps.trend),
      },
      renewals: {
        count: varyCount(ctx, base.financial.renewals.count),
        ratePct: varyPct(ctx, base.financial.renewals.ratePct, 3),
        change: varyChange(ctx, base.financial.renewals.change, 2),
        trend: varyTrend(ctx, base.financial.renewals.trend),
      },
      billingSuccess: (() => {
        const success = varyPct(ctx, base.financial.billingSuccess.successPct, 2.5);
        const retry = Math.round(Math.min(100 - success, varyPct(ctx, base.financial.billingSuccess.retryPct, 1.5)) * 10) / 10;
        const failed = Math.round(Math.max(0, 100 - success - retry) * 10) / 10;
        return { successPct: success, retryPct: retry, failedPct: failed };
      })(),
    },
    operational: {
      activation: (() => {
        const success = varyPct(ctx, base.operational.activation.successPct, 2);
        return {
          successPct: success,
          failPct: Math.round((100 - success) * 10) / 10,
          trend: varyTrend(ctx, base.operational.activation.trend, 1).map((v) => Math.min(99.9, v)),
        };
      })(),
      provisioning: base.operational.provisioning.map((p) => ({ status: p.status, count: varyCount(ctx, p.count) })),
      orders: base.operational.orders.map((o) => ({ stage: o.stage, count: varyCount(ctx, o.count) })),
    },
    traffic: {
      labels: base.traffic.labels.map((t) => ({
        label: t.label,
        sharePct: varyPct(ctx, t.sharePct, 2.5),
        change: varyChange(ctx, t.change, 2),
      })),
      unmetered: {
        sharePct: varyPct(ctx, base.traffic.unmetered.sharePct, 2),
        apps: varyCount(stockCtx, base.traffic.unmetered.apps),
        change: varyChange(ctx, base.traffic.unmetered.change, 2),
      },
      policyFlags: {
        fairUsage: varyCount(ctx, base.traffic.policyFlags.fairUsage),
        qosThrottled: varyCount(ctx, base.traffic.policyFlags.qosThrottled),
        sponsoredData: varyCount(ctx, base.traffic.policyFlags.sponsoredData),
      },
    },
    iot: {
      poolConsumptionPct: varyPct(ctx, base.iot.poolConsumptionPct),
      poolTrend: varyTrend(ctx, base.iot.poolTrend),
      devices: {
        active: varyCount(stockCtx, base.iot.devices.active),
        inactive: varyCount(stockCtx, base.iot.devices.inactive),
      },
      health: base.iot.health.map((h) => ({ status: h.status, count: varyCount(stockCtx, h.count) })),
      thresholds: {
        breached: varyCount(ctx, base.iot.thresholds.breached),
        warning: varyCount(ctx, base.iot.thresholds.warning),
      },
    },
    predictive: {
      churnRisk: base.predictive.churnRisk.map((c, i) => ({ band: c.band, pct: churnPcts[i] })),
      segments: base.predictive.segments.map((s) => ({
        name: s.name,
        size: varyCount(stockCtx, s.size),
        change: varyChange(ctx, s.change, 3),
      })),
      recommendations: base.predictive.recommendations.map((r) => ({ signal: r.signal, count: varyCount(stockCtx, r.count) })),
    },
  };
}

// ---------------------------------------------------------------------------
// Small local presentational helpers (kept local to avoid touching exports).
// ---------------------------------------------------------------------------

function changeColor(change: number, invert = false): string {
  if (change === 0) return "text-muted-foreground";
  const positive = invert ? change < 0 : change > 0;
  return positive ? "text-emerald-600 dark:text-emerald-400" : "text-red-600 dark:text-red-400";
}

function ChangeBadge({ change, invert }: { change: number; invert?: boolean }) {
  const Icon = change === 0 ? Minus : change > 0 ? ArrowUp : ArrowDown;
  const sign = change > 0 ? "+" : "";
  return (
    <span className={`inline-flex items-center gap-0.5 text-xs font-medium ${changeColor(change, invert)}`}>
      <Icon className="h-3 w-3" />
      {sign}
      {change.toFixed(1)}%
    </span>
  );
}

function ShareBar({ value, max, color = "bg-fuchsia-500" }: { value: number; max: number; color?: string }) {
  const pct = max > 0 ? Math.max(2, Math.min(100, (value / max) * 100)) : 0;
  return (
    <div className="h-2 w-full rounded-full bg-muted">
      <div className={`h-full rounded-full ${color}`} style={{ width: `${pct}%` }} />
    </div>
  );
}

function TrendSparkline({ values, color = "rgb(217 70 239)", testId }: { values: number[]; color?: string; testId?: string }) {
  if (values.length < 2) return null;
  const width = 100;
  const height = 28;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const range = max - min || 1;
  const step = width / (values.length - 1);
  const d = values
    .map((v, i) => `${i === 0 ? "M" : "L"}${(i * step).toFixed(2)} ${(height - ((v - min) / range) * height).toFixed(2)}`)
    .join(" ");
  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      className="mt-2 h-8 w-full"
      preserveAspectRatio="none"
      role="img"
      aria-label="Trend sparkline"
      data-testid={testId}
    >
      <path d={d} fill="none" stroke={color} strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

function StackedBar({ parts }: { parts: Array<{ label: string; value: number; color: string }> }) {
  const total = parts.reduce((sum, p) => sum + p.value, 0) || 1;
  return (
    <div className="flex h-3 w-full overflow-hidden rounded-full bg-muted">
      {parts.map((p) => (
        <div key={p.label} className={p.color} style={{ width: `${(p.value / total) * 100}%` }} title={`${p.label}: ${p.value}`} />
      ))}
    </div>
  );
}

const STACK_COLORS = ["bg-fuchsia-600", "bg-fuchsia-400", "bg-violet-400", "bg-amber-400", "bg-rose-400", "bg-slate-400"];

function aniSlug(label: string): string {
  return label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

function Legend({ parts }: { parts: Array<{ label: string; value: string; color: string; metricId?: string }> }) {
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
      {parts.map((p) => (
        <span key={p.label} className="inline-flex items-center gap-1.5 min-w-0">
          <span className={`h-2 w-2 shrink-0 rounded-full ${p.color.replace("bg-", "bg-")}`} />
          <span className="break-words">
            {p.label} <span className="font-medium text-foreground">{p.value}</span>
          </span>
          {p.metricId && <MetricInfo metricId={p.metricId} isDemo />}
        </span>
      ))}
    </div>
  );
}

interface StatTileProps {
  title: string;
  metricId: string;
  value: string;
  change?: number;
  invert?: boolean;
  sub?: string;
  trend?: number[];
  icon?: React.ReactNode;
  testId: string;
}

function StatTile({ title, metricId, value, change, invert, sub, trend, icon, testId }: StatTileProps) {
  return (
    <div className="rounded-lg border p-3 min-w-0" data-testid={`tile-${testId}`}>
      <div className="flex items-center gap-1.5 min-w-0">
        {icon}
        <span className="text-xs font-medium text-muted-foreground truncate">{title}</span>
        <MetricInfo metricId={metricId} isDemo />
      </div>
      <div className="mt-1.5 flex items-baseline gap-2 min-w-0">
        <span className="text-xl font-bold break-words" data-testid={`text-${testId}-value`}>{value}</span>
        {change !== undefined && <ChangeBadge change={change} invert={invert} />}
      </div>
      {sub && <div className="mt-0.5 text-xs text-muted-foreground break-words">{sub}</div>}
      {trend && <TrendSparkline values={trend} testId={`${testId}-sparkline`} />}
    </div>
  );
}

function SubGroup({
  title,
  metricId,
  description,
  icon,
  badge,
  children,
  className = "",
}: {
  title: string;
  metricId?: string;
  description: string;
  icon: React.ReactNode;
  badge?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={`rounded-lg border p-4 space-y-3 min-w-0 ${className}`}>
      <div className="space-y-1">
        <div className="flex items-center gap-2 flex-wrap">
          {icon}
          <span className="text-sm font-semibold">{title}</span>
          {metricId && <MetricInfo metricId={metricId} isDemo />}
          {badge}
        </div>
        <div className="text-xs text-muted-foreground break-words">{description}</div>
      </div>
      {children}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Main section
// ---------------------------------------------------------------------------

const ANI_BRAND_STORAGE_KEY = "ani-brand-filter";
const ANI_PERIOD_STORAGE_KEY = "ani-period-filter";

function readSessionValue(key: string, fallback: string): string {
  try {
    return sessionStorage.getItem(key) ?? fallback;
  } catch {
    return fallback;
  }
}

function writeSessionValue(key: string, value: string) {
  try {
    sessionStorage.setItem(key, value);
  } catch {
    // session persistence is best-effort
  }
}

export function AdvancedNetworkInsightsSection({ demoMode }: { demoMode: boolean }) {
  const [brandId, setBrandId] = useState<string>(() => readSessionValue(ANI_BRAND_STORAGE_KEY, "all"));
  const [period, setPeriod] = useState<AdvancedInsightsPeriod>(() => {
    const stored = readSessionValue(ANI_PERIOD_STORAGE_KEY, "30d");
    return ANI_PERIODS.some((p) => p.value === stored) ? (stored as AdvancedInsightsPeriod) : "30d";
  });

  const { data: brandsList = [] } = useQuery<Array<{ id: string; name: string }>>({
    queryKey: ["/api/admin/brands"],
  });

  const handleBrandChange = (value: string) => {
    setBrandId(value);
    writeSessionValue(ANI_BRAND_STORAGE_KEY, value);
  };
  const handlePeriodChange = (value: AdvancedInsightsPeriod) => {
    setPeriod(value);
    writeSessionValue(ANI_PERIOD_STORAGE_KEY, value);
  };

  const d = useMemo(() => buildAdvancedNetworkInsights(brandId, period), [brandId, period]);
  const maxInventory = Math.max(1, ...d.subscriberLines.simInventory.map((s) => s.count));
  const maxProvisioning = Math.max(1, ...d.operational.provisioning.map((p) => p.count));
  const maxOrders = Math.max(1, ...d.operational.orders.map((o) => o.count));
  const maxSegment = Math.max(1, ...d.predictive.segments.map((s) => s.size));
  const maxReco = Math.max(1, ...d.predictive.recommendations.map((r) => r.count));
  const maxTraffic = Math.max(1, ...d.traffic.labels.map((t) => t.sharePct));

  return (
    <Card data-testid="card-advanced-network-insights">
      <CardHeader className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
        <div className="space-y-1.5">
          <CardTitle className="flex items-center gap-2 flex-wrap">
            <Network className="h-5 w-5 text-fuchsia-600" />
            Advanced Network Insights
            <span
              className="rounded-full border border-dashed border-muted-foreground/40 px-2 py-0.5 text-[10px] font-normal text-muted-foreground"
              title="Sample data shown until the BrandIQ network data pipeline is connected"
              data-testid="badge-advanced-insights-demo"
            >
              Demo data
            </span>
          </CardTitle>
          <CardDescription className="break-words">
            Deeper telecom and network data points from the BrandIQ capability set — subscriber lines, usage, financial,
            operational, traffic intelligence, IoT, and predictive signals. Sample data shapes the future live pipeline.
          </CardDescription>
        </div>
        {demoMode && (
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <div className="flex items-center gap-1 bg-background dark:bg-muted rounded-lg p-1 border">
              {ANI_PERIODS.map((p) => (
                <Button
                  key={p.value}
                  variant={period === p.value ? "default" : "ghost"}
                  size="sm"
                  onClick={() => handlePeriodChange(p.value)}
                  className="text-xs"
                  data-testid={`button-ani-period-${p.value}`}
                >
                  {p.label}
                </Button>
              ))}
            </div>
            <Select value={brandId} onValueChange={handleBrandChange}>
              <SelectTrigger className="w-[200px]" data-testid="select-ani-brand">
                <SelectValue placeholder="All brands" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All brands</SelectItem>
                {brandsList.map((b) => (
                  <SelectItem key={b.id} value={b.id}>
                    {b.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        )}
      </CardHeader>
      <CardContent className="min-w-0">
        {!demoMode ? (
          <div className="rounded-lg border border-dashed bg-muted/20 p-6 text-center text-sm text-muted-foreground" data-testid="text-advanced-insights-empty">
            This section is powered by sample data for now. Turn on <span className="font-medium text-foreground">demo data</span> above
            to preview the full Advanced Network Insights layout.
          </div>
        ) : (
          <div className="grid gap-4 grid-cols-1 xl:grid-cols-2 min-w-0">
            {/* 1. Subscriber & Line Metrics */}
            <SubGroup
              title="Subscriber & line metrics"
              description="Line counts, activation flow, SIM inventory, porting, and where subscribers sit in the lifecycle."
              icon={<Users className="h-4 w-4 text-fuchsia-600" />}
            >
              <div className="grid gap-3 sm:grid-cols-2">
                <StatTile
                  title="Active lines"
                  metricId="ani-active-lines"
                  value={d.subscriberLines.activeLines.current.toLocaleString()}
                  change={d.subscriberLines.activeLines.change}
                  trend={d.subscriberLines.activeLines.trend}
                  icon={<Signal className="h-3.5 w-3.5 text-fuchsia-600" />}
                  testId="ani-active-lines"
                />
                <div className="rounded-lg border p-3 min-w-0" data-testid="tile-ani-activation-split">
                  <div className="flex items-center gap-1.5">
                    <PhoneCall className="h-3.5 w-3.5 text-fuchsia-600" />
                    <span className="text-xs font-medium text-muted-foreground">Activated vs pending</span>
                    <MetricInfo metricId="ani-activation-split" isDemo />
                  </div>
                  <div className="mt-2 space-y-2">
                    <StackedBar
                      parts={d.subscriberLines.activationSplit.map((s, i) => ({
                        label: s.label,
                        value: s.count,
                        color: STACK_COLORS[i],
                      }))}
                    />
                    <Legend
                      parts={d.subscriberLines.activationSplit.map((s, i) => ({
                        label: s.label,
                        value: s.count.toLocaleString(),
                        color: STACK_COLORS[i],
                        metricId: `ani-activation-${aniSlug(s.label)}`,
                      }))}
                    />
                  </div>
                </div>
              </div>
              <div className="rounded-lg border p-3 min-w-0" data-testid="tile-ani-sim-inventory">
                <div className="flex items-center gap-1.5">
                  <CreditCard className="h-3.5 w-3.5 text-fuchsia-600" />
                  <span className="text-xs font-medium text-muted-foreground">SIM / eSIM inventory status</span>
                  <MetricInfo metricId="ani-sim-inventory" isDemo />
                </div>
                <div className="mt-2 space-y-2">
                  {d.subscriberLines.simInventory.map((row) => (
                    <div key={row.label} className="space-y-1">
                      <div className="flex items-center justify-between text-sm">
                        <span className="flex items-center gap-1 min-w-0">
                          <span className="truncate">{row.label}</span>
                          <MetricInfo metricId={`ani-sim-${aniSlug(row.label)}`} isDemo />
                        </span>
                        <span className="text-muted-foreground tabular-nums">{row.count.toLocaleString()}</span>
                      </div>
                      <ShareBar value={row.count} max={maxInventory} color={row.label.startsWith("eSIM") ? "bg-fuchsia-500" : "bg-fuchsia-300"} />
                    </div>
                  ))}
                </div>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="rounded-lg border p-3 min-w-0" data-testid="tile-ani-port-activity">
                  <div className="flex items-center gap-1.5">
                    <ArrowLeftRight className="h-3.5 w-3.5 text-fuchsia-600" />
                    <span className="text-xs font-medium text-muted-foreground">Port-in / port-out</span>
                    <MetricInfo metricId="ani-port-activity" isDemo />
                  </div>
                  <div className="mt-2 grid grid-cols-2 gap-2 text-sm">
                    <div>
                      <div className="text-lg font-bold">{d.subscriberLines.portActivity.portIns}</div>
                      <div className="flex items-center gap-1 text-xs text-muted-foreground">
                        Port-ins <ChangeBadge change={d.subscriberLines.portActivity.portInsChange} />
                        <MetricInfo metricId="ani-port-ins" isDemo />
                      </div>
                    </div>
                    <div>
                      <div className="text-lg font-bold">{d.subscriberLines.portActivity.portOuts}</div>
                      <div className="flex items-center gap-1 text-xs text-muted-foreground">
                        Port-outs <ChangeBadge change={d.subscriberLines.portActivity.portOutsChange} invert />
                        <MetricInfo metricId="ani-port-outs" isDemo />
                      </div>
                    </div>
                  </div>
                  <TrendSparkline values={d.subscriberLines.portActivity.trend.map((t) => t.ins - t.outs)} testId="ani-port-activity-sparkline" />
                  <div className="text-[10px] text-muted-foreground">Net porting balance across the window</div>
                </div>
                <div className="rounded-lg border p-3 min-w-0" data-testid="tile-ani-lifecycle-stages">
                  <div className="flex items-center gap-1.5">
                    <Layers className="h-3.5 w-3.5 text-fuchsia-600" />
                    <span className="text-xs font-medium text-muted-foreground">Lifecycle stage distribution</span>
                    <MetricInfo metricId="ani-lifecycle-stages" isDemo />
                  </div>
                  <div className="mt-2 space-y-2">
                    <StackedBar
                      parts={d.subscriberLines.lifecycleStages.map((s, i) => ({
                        label: s.stage,
                        value: s.pct,
                        color: STACK_COLORS[i % STACK_COLORS.length],
                      }))}
                    />
                    <Legend
                      parts={d.subscriberLines.lifecycleStages.map((s, i) => ({
                        label: s.stage,
                        value: `${s.pct}%`,
                        color: STACK_COLORS[i % STACK_COLORS.length],
                        metricId: `ani-lifecycle-${aniSlug(s.stage)}`,
                      }))}
                    />
                  </div>
                </div>
              </div>
            </SubGroup>

            {/* 2. Usage Metrics */}
            <SubGroup
              title="Usage metrics"
              description="Consumption across data, voice, SMS, roaming, hotspot, shared pools, and boosters with trend lines."
              icon={<Gauge className="h-4 w-4 text-fuchsia-600" />}
            >
              <div className="grid gap-3 sm:grid-cols-2">
                <StatTile
                  title="Data consumption"
                  metricId="ani-usage-data"
                  value={d.usage.data.headline}
                  change={d.usage.data.change}
                  trend={d.usage.data.trend}
                  icon={<Activity className="h-3.5 w-3.5 text-fuchsia-600" />}
                  testId="ani-usage-data"
                />
                <StatTile
                  title="Voice usage"
                  metricId="ani-usage-voice"
                  value={d.usage.voice.headline}
                  change={d.usage.voice.change}
                  trend={d.usage.voice.trend}
                  icon={<PhoneCall className="h-3.5 w-3.5 text-fuchsia-600" />}
                  testId="ani-usage-voice"
                />
                <StatTile
                  title="SMS utilization"
                  metricId="ani-usage-sms"
                  value={d.usage.sms.headline}
                  change={d.usage.sms.change}
                  trend={d.usage.sms.trend}
                  icon={<Activity className="h-3.5 w-3.5 text-fuchsia-600" />}
                  testId="ani-usage-sms"
                />
                <StatTile
                  title="Roaming consumption"
                  metricId="ani-usage-roaming"
                  value={d.usage.roaming.headline}
                  change={d.usage.roaming.change}
                  trend={d.usage.roaming.trend}
                  icon={<Radar className="h-3.5 w-3.5 text-fuchsia-600" />}
                  testId="ani-usage-roaming"
                />
                <StatTile
                  title="Hotspot usage"
                  metricId="ani-usage-hotspot"
                  value={d.usage.hotspot.headline}
                  change={d.usage.hotspot.change}
                  trend={d.usage.hotspot.trend}
                  icon={<Wifi className="h-3.5 w-3.5 text-fuchsia-600" />}
                  testId="ani-usage-hotspot"
                />
                <StatTile
                  title="Booster consumption"
                  metricId="ani-usage-booster"
                  value={d.usage.booster.headline}
                  change={d.usage.booster.change}
                  trend={d.usage.booster.trend}
                  icon={<BatteryCharging className="h-3.5 w-3.5 text-fuchsia-600" />}
                  testId="ani-usage-booster"
                />
              </div>
              <div className="rounded-lg border p-3 min-w-0" data-testid="tile-ani-usage-shared-pool">
                <div className="flex items-center gap-1.5">
                  <Layers className="h-3.5 w-3.5 text-fuchsia-600" />
                  <span className="text-xs font-medium text-muted-foreground">Shared pool utilization</span>
                  <MetricInfo metricId="ani-usage-shared-pool" isDemo />
                </div>
                <div className="mt-2 flex items-center gap-3">
                  <span className="text-xl font-bold">{d.usage.sharedPool.utilizationPct}%</span>
                  <ChangeBadge change={d.usage.sharedPool.change} />
                  <span className="text-xs text-muted-foreground">{d.usage.sharedPool.poolLabel}</span>
                </div>
                <div className="mt-2">
                  <ShareBar value={d.usage.sharedPool.utilizationPct} max={100} />
                </div>
              </div>
            </SubGroup>

            {/* 3. Financial Metrics */}
            <SubGroup
              title="Financial metrics"
              description="Wallets, top-ups, renewals, and recurring billing health. MRR, ARPU, and churn live in Business KPIs above."
              icon={<Wallet className="h-4 w-4 text-fuchsia-600" />}
            >
              <div className="grid gap-3 sm:grid-cols-2">
                <StatTile
                  title="Wallet balances"
                  metricId="ani-fin-wallet"
                  value={d.financial.walletBalances.total}
                  change={d.financial.walletBalances.change}
                  sub={`Avg ${d.financial.walletBalances.avg} per wallet`}
                  icon={<Wallet className="h-3.5 w-3.5 text-fuchsia-600" />}
                  testId="ani-fin-wallet"
                />
                <StatTile
                  title="Top-up activity"
                  metricId="ani-fin-topups"
                  value={d.financial.topUps.count.toLocaleString()}
                  change={d.financial.topUps.change}
                  sub={`${d.financial.topUps.volume} total volume`}
                  trend={d.financial.topUps.trend}
                  icon={<BatteryCharging className="h-3.5 w-3.5 text-fuchsia-600" />}
                  testId="ani-fin-topups"
                />
                <StatTile
                  title="Subscription renewals"
                  metricId="ani-fin-renewals"
                  value={d.financial.renewals.count.toLocaleString()}
                  change={d.financial.renewals.change}
                  sub={`${d.financial.renewals.ratePct}% renewal rate`}
                  trend={d.financial.renewals.trend}
                  icon={<Activity className="h-3.5 w-3.5 text-fuchsia-600" />}
                  testId="ani-fin-renewals"
                />
                <div className="rounded-lg border p-3 min-w-0" data-testid="tile-ani-fin-billing-success">
                  <div className="flex items-center gap-1.5">
                    <CreditCard className="h-3.5 w-3.5 text-fuchsia-600" />
                    <span className="text-xs font-medium text-muted-foreground">Recurring billing success</span>
                    <MetricInfo metricId="ani-fin-billing-success" isDemo />
                  </div>
                  <div className="mt-2 space-y-2">
                    <StackedBar
                      parts={[
                        { label: "Succeeded", value: d.financial.billingSuccess.successPct, color: "bg-emerald-500" },
                        { label: "Recovered on retry", value: d.financial.billingSuccess.retryPct, color: "bg-amber-400" },
                        { label: "Failed", value: d.financial.billingSuccess.failedPct, color: "bg-rose-400" },
                      ]}
                    />
                    <Legend
                      parts={[
                        { label: "Succeeded", value: `${d.financial.billingSuccess.successPct}%`, color: "bg-emerald-500", metricId: "ani-billing-succeeded" },
                        { label: "Retry", value: `${d.financial.billingSuccess.retryPct}%`, color: "bg-amber-400", metricId: "ani-billing-retry" },
                        { label: "Failed", value: `${d.financial.billingSuccess.failedPct}%`, color: "bg-rose-400", metricId: "ani-billing-failed" },
                      ]}
                    />
                  </div>
                </div>
              </div>
            </SubGroup>

            {/* 4. Operational Metrics */}
            <SubGroup
              title="Operational metrics"
              description="How activations, provisioning, and orders are flowing through the platform right now."
              icon={<Cpu className="h-4 w-4 text-fuchsia-600" />}
            >
              <StatTile
                title="Activation success rate"
                metricId="ani-ops-activation-rate"
                value={`${d.operational.activation.successPct}%`}
                sub={`${d.operational.activation.failPct}% of attempts failed in the window`}
                trend={d.operational.activation.trend}
                icon={<Signal className="h-3.5 w-3.5 text-fuchsia-600" />}
                testId="ani-ops-activation-rate"
              />
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="rounded-lg border p-3 min-w-0" data-testid="tile-ani-ops-provisioning">
                  <div className="flex items-center gap-1.5">
                    <Layers className="h-3.5 w-3.5 text-fuchsia-600" />
                    <span className="text-xs font-medium text-muted-foreground">Provisioning lifecycle</span>
                    <MetricInfo metricId="ani-ops-provisioning" isDemo />
                  </div>
                  <div className="mt-2 space-y-2">
                    {d.operational.provisioning.map((row) => (
                      <div key={row.status} className="space-y-1">
                        <div className="flex items-center justify-between text-sm">
                          <span className="flex items-center gap-1 min-w-0">
                            <span className="truncate">{row.status}</span>
                            <MetricInfo metricId={`ani-prov-${aniSlug(row.status)}`} isDemo />
                          </span>
                          <span className="text-muted-foreground tabular-nums">{row.count.toLocaleString()}</span>
                        </div>
                        <ShareBar
                          value={row.count}
                          max={maxProvisioning}
                          color={row.status.startsWith("Failed") ? "bg-rose-400" : "bg-fuchsia-400"}
                        />
                      </div>
                    ))}
                  </div>
                </div>
                <div className="rounded-lg border p-3 min-w-0" data-testid="tile-ani-ops-orders">
                  <div className="flex items-center gap-1.5">
                    <ArrowLeftRight className="h-3.5 w-3.5 text-fuchsia-600" />
                    <span className="text-xs font-medium text-muted-foreground">Order processing</span>
                    <MetricInfo metricId="ani-ops-orders" isDemo />
                  </div>
                  <div className="mt-2 space-y-2">
                    {d.operational.orders.map((row) => (
                      <div key={row.stage} className="space-y-1">
                        <div className="flex items-center justify-between text-sm">
                          <span className="flex items-center gap-1 min-w-0">
                            <span className="truncate">{row.stage}</span>
                            <MetricInfo metricId={`ani-order-${aniSlug(row.stage)}`} isDemo />
                          </span>
                          <span className="text-muted-foreground tabular-nums">{row.count.toLocaleString()}</span>
                        </div>
                        <ShareBar value={row.count} max={maxOrders} color="bg-fuchsia-300" />
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </SubGroup>

            {/* 5. Traffic Intelligence (DPI) */}
            <SubGroup
              title="Traffic intelligence (DPI)"
              description="Traffic labels beyond app categories — VPN, hotspot, enterprise, sponsored apps, and policy flags."
              icon={<Radar className="h-4 w-4 text-fuchsia-600" />}
            >
              <div className="rounded-lg border p-3 min-w-0" data-testid="tile-ani-dpi-labels">
                <div className="flex items-center gap-1.5">
                  <Radar className="h-3.5 w-3.5 text-fuchsia-600" />
                  <span className="text-xs font-medium text-muted-foreground">Traffic label breakdown</span>
                  <MetricInfo metricId="ani-dpi-labels" isDemo />
                </div>
                <div className="mt-2 space-y-2">
                  {d.traffic.labels.map((row) => (
                    <div key={row.label} className="space-y-1">
                      <div className="flex items-center justify-between text-sm">
                        <span className="flex items-center gap-1 min-w-0">
                          <span className="truncate">{row.label}</span>
                          <MetricInfo metricId={`ani-traffic-${aniSlug(row.label)}`} isDemo />
                        </span>
                        <span className="flex items-center gap-2 text-muted-foreground">
                          <span className="tabular-nums">{row.sharePct}%</span>
                          <ChangeBadge change={row.change} />
                        </span>
                      </div>
                      <ShareBar value={row.sharePct} max={maxTraffic} />
                    </div>
                  ))}
                </div>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <StatTile
                  title="Unmetered / sponsored apps"
                  metricId="ani-dpi-unmetered"
                  value={`${d.traffic.unmetered.sharePct}%`}
                  change={d.traffic.unmetered.change}
                  sub={`${d.traffic.unmetered.apps} sponsored apps tracked`}
                  icon={<Wifi className="h-3.5 w-3.5 text-fuchsia-600" />}
                  testId="ani-dpi-unmetered"
                />
                <div className="rounded-lg border p-3 min-w-0" data-testid="tile-ani-dpi-policy-flags">
                  <div className="flex items-center gap-1.5">
                    <ShieldAlert className="h-3.5 w-3.5 text-fuchsia-600" />
                    <span className="text-xs font-medium text-muted-foreground">Fair-usage / QoS policy flags</span>
                    <MetricInfo metricId="ani-dpi-policy-flags" isDemo />
                  </div>
                  <div className="mt-2 grid grid-cols-3 gap-2 text-center">
                    <div>
                      <div className="text-lg font-bold">{d.traffic.policyFlags.fairUsage}</div>
                      <div className="flex items-center justify-center gap-0.5 text-[10px] text-muted-foreground">
                        Fair usage <MetricInfo metricId="ani-policy-fair-usage" isDemo />
                      </div>
                    </div>
                    <div>
                      <div className="text-lg font-bold">{d.traffic.policyFlags.qosThrottled}</div>
                      <div className="flex items-center justify-center gap-0.5 text-[10px] text-muted-foreground">
                        QoS throttled <MetricInfo metricId="ani-policy-qos-throttled" isDemo />
                      </div>
                    </div>
                    <div>
                      <div className="text-lg font-bold">{d.traffic.policyFlags.sponsoredData}</div>
                      <div className="flex items-center justify-center gap-0.5 text-[10px] text-muted-foreground">
                        Sponsored data <MetricInfo metricId="ani-policy-sponsored-data" isDemo />
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </SubGroup>

            {/* 6. IoT / M2M */}
            <SubGroup
              title="IoT / M2M"
              description="Fleet-level view of pooled data, device connectivity health, and usage threshold monitoring."
              icon={<Cpu className="h-4 w-4 text-fuchsia-600" />}
            >
              <div className="grid gap-3 sm:grid-cols-2">
                <StatTile
                  title="Pool consumption"
                  metricId="ani-iot-pool"
                  value={`${d.iot.poolConsumptionPct}%`}
                  sub="Of the shared IoT data pool used this cycle"
                  trend={d.iot.poolTrend}
                  icon={<Gauge className="h-3.5 w-3.5 text-fuchsia-600" />}
                  testId="ani-iot-pool"
                />
                <div className="rounded-lg border p-3 min-w-0" data-testid="tile-ani-iot-devices">
                  <div className="flex items-center gap-1.5">
                    <Cpu className="h-3.5 w-3.5 text-fuchsia-600" />
                    <span className="text-xs font-medium text-muted-foreground">Active vs inactive devices</span>
                    <MetricInfo metricId="ani-iot-devices" isDemo />
                  </div>
                  <div className="mt-2 space-y-2">
                    <StackedBar
                      parts={[
                        { label: "Active", value: d.iot.devices.active, color: "bg-emerald-500" },
                        { label: "Inactive", value: d.iot.devices.inactive, color: "bg-slate-400" },
                      ]}
                    />
                    <Legend
                      parts={[
                        { label: "Active", value: d.iot.devices.active.toLocaleString(), color: "bg-emerald-500", metricId: "ani-iot-devices-active" },
                        { label: "Inactive", value: d.iot.devices.inactive.toLocaleString(), color: "bg-slate-400", metricId: "ani-iot-devices-inactive" },
                      ]}
                    />
                  </div>
                </div>
                <div className="rounded-lg border p-3 min-w-0" data-testid="tile-ani-iot-health">
                  <div className="flex items-center gap-1.5">
                    <Activity className="h-3.5 w-3.5 text-fuchsia-600" />
                    <span className="text-xs font-medium text-muted-foreground">Device connectivity health</span>
                    <MetricInfo metricId="ani-iot-health" isDemo />
                  </div>
                  <div className="mt-2 space-y-2">
                    <StackedBar
                      parts={d.iot.health.map((h) => ({
                        label: h.status,
                        value: h.count,
                        color: h.status === "Healthy" ? "bg-emerald-500" : h.status === "Degraded" ? "bg-amber-400" : "bg-rose-400",
                      }))}
                    />
                    <Legend
                      parts={d.iot.health.map((h) => ({
                        label: h.status,
                        value: h.count.toLocaleString(),
                        color: h.status === "Healthy" ? "bg-emerald-500" : h.status === "Degraded" ? "bg-amber-400" : "bg-rose-400",
                        metricId: `ani-iot-health-${aniSlug(h.status)}`,
                      }))}
                    />
                  </div>
                </div>
                <div className="rounded-lg border p-3 min-w-0" data-testid="tile-ani-iot-thresholds">
                  <div className="flex items-center gap-1.5">
                    <ShieldAlert className="h-3.5 w-3.5 text-fuchsia-600" />
                    <span className="text-xs font-medium text-muted-foreground">Threshold monitoring</span>
                    <MetricInfo metricId="ani-iot-thresholds" isDemo />
                  </div>
                  <div className="mt-2 grid grid-cols-2 gap-2 text-center">
                    <div>
                      <div className="text-lg font-bold text-rose-500">{d.iot.thresholds.breached}</div>
                      <div className="flex items-center justify-center gap-0.5 text-[10px] text-muted-foreground">
                        Thresholds breached <MetricInfo metricId="ani-threshold-breached" isDemo />
                      </div>
                    </div>
                    <div>
                      <div className="text-lg font-bold text-amber-500">{d.iot.thresholds.warning}</div>
                      <div className="flex items-center justify-center gap-0.5 text-[10px] text-muted-foreground">
                        Approaching limit <MetricInfo metricId="ani-threshold-warning" isDemo />
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </SubGroup>

            {/* 7. Predictive Intelligence (preview) */}
            <SubGroup
              title="Predictive intelligence"
              description="Forward-looking signals from the next-generation BrandIQ roadmap — churn risk, dynamic segments, and offer recommendations."
              icon={<Brain className="h-4 w-4 text-fuchsia-600" />}
              badge={
                <Badge variant="outline" className="border-fuchsia-300 text-fuchsia-600 dark:border-fuchsia-700 dark:text-fuchsia-400" data-testid="badge-predictive-preview">
                  Preview
                </Badge>
              }
              className="xl:col-span-2 border-dashed"
            >
              <div className="grid gap-3 md:grid-cols-3">
                <div className="rounded-lg border p-3 min-w-0" data-testid="tile-ani-predict-churn-risk">
                  <div className="flex items-center gap-1.5">
                    <ShieldAlert className="h-3.5 w-3.5 text-fuchsia-600" />
                    <span className="text-xs font-medium text-muted-foreground">Churn risk distribution</span>
                    <MetricInfo metricId="ani-predict-churn-risk" isDemo />
                  </div>
                  <div className="mt-2 space-y-2">
                    {d.predictive.churnRisk.map((row) => (
                      <div key={row.band} className="space-y-1">
                        <div className="flex items-center justify-between text-sm">
                          <span className="flex items-center gap-1">
                            {row.band}
                            <MetricInfo metricId={`ani-churn-${aniSlug(row.band)}`} isDemo />
                          </span>
                          <span className="text-muted-foreground tabular-nums">{row.pct}%</span>
                        </div>
                        <ShareBar
                          value={row.pct}
                          max={100}
                          color={row.band === "High risk" ? "bg-rose-400" : row.band === "Medium risk" ? "bg-amber-400" : "bg-emerald-500"}
                        />
                      </div>
                    ))}
                  </div>
                </div>
                <div className="rounded-lg border p-3 min-w-0" data-testid="tile-ani-predict-segments">
                  <div className="flex items-center gap-1.5">
                    <Users className="h-3.5 w-3.5 text-fuchsia-600" />
                    <span className="text-xs font-medium text-muted-foreground">Dynamic segments</span>
                    <MetricInfo metricId="ani-predict-segments" isDemo />
                  </div>
                  <div className="mt-2 space-y-2">
                    {d.predictive.segments.map((row) => (
                      <div key={row.name} className="space-y-1">
                        <div className="flex items-center justify-between text-sm gap-2">
                          <span className="flex items-center gap-1 min-w-0">
                            <span className="truncate">{row.name}</span>
                            <MetricInfo metricId={`ani-segment-${aniSlug(row.name)}`} isDemo />
                          </span>
                          <span className="flex items-center gap-2 text-muted-foreground shrink-0">
                            <span className="tabular-nums">{row.size.toLocaleString()}</span>
                            <ChangeBadge change={row.change} />
                          </span>
                        </div>
                        <ShareBar value={row.size} max={maxSegment} color="bg-violet-400" />
                      </div>
                    ))}
                  </div>
                </div>
                <div className="rounded-lg border p-3 min-w-0" data-testid="tile-ani-predict-recommendations">
                  <div className="flex items-center gap-1.5">
                    <Brain className="h-3.5 w-3.5 text-fuchsia-600" />
                    <span className="text-xs font-medium text-muted-foreground">Recommendation signals</span>
                    <MetricInfo metricId="ani-predict-recommendations" isDemo />
                  </div>
                  <div className="mt-2 space-y-2">
                    {d.predictive.recommendations.map((row) => (
                      <div key={row.signal} className="space-y-1">
                        <div className="flex items-center justify-between text-sm">
                          <span className="flex items-center gap-1 min-w-0">
                            <span className="truncate">{row.signal}</span>
                            <MetricInfo metricId={`ani-rec-${aniSlug(row.signal)}`} isDemo />
                          </span>
                          <span className="text-muted-foreground tabular-nums">{row.count.toLocaleString()}</span>
                        </div>
                        <ShareBar value={row.count} max={maxReco} color="bg-fuchsia-400" />
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </SubGroup>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
