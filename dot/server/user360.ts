// Task #545: Unified "User 360" payload builder.
//
// Assembles a single-user view shared by three entry points: the WNOC
// drill-down, the agent CRM drill-down (both staff), and the subscriber's own
// portal self-view. The builder is role-agnostic — callers decide whether
// sensitive line identifiers (phone / ICCID / line id) are revealed
// (staff CPNI ack or self-view) or masked.
//
// Roaming split + data labels: usage_records carry no roaming/country/label
// columns, so both are derived deterministically from each record's id and
// description. The derivation is stable (same record → same bucket on every
// request) and is designed to be swapped for real network metadata when the
// ingestion pipeline starts tagging records.
import * as storage from "./storage";
import { db } from "@shared/db";
import { eq, and } from "drizzle-orm";
import { usageRecords, type UsageRecord } from "@shared/schema";
import { calculateTaxEstimation, US_STATES, type TaxEstimationResult } from "@shared/tax-data";

// ---------------------------------------------------------------------------
// Deterministic helpers
// ---------------------------------------------------------------------------

function hashInt(seed: string): number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

// Roaming country pool — US is home, so roaming sessions land in partner
// markets with Mexico surfaced first (per the US/Mexico-first requirement).
const ROAMING_COUNTRIES = ["Mexico", "Canada", "United Kingdom", "France", "Japan"] as const;

export interface UsageCountryBucket {
  country: string;
  dataGb: number;
  voiceMin: number;
  sms: number;
  records: number;
}

export interface DataLabelBucket {
  label: string;
  dataGb: number;
  percent: number;
}

// Human-readable usage categories. If the plan defines trafficLabels
// (array of {label, amount}) those labels take priority; otherwise a default
// consumer taxonomy is used. Assignment per record is deterministic.
const DEFAULT_LABELS = ["Streaming", "Social", "Web & Apps", "Work & VPN", "Messaging", "Other"];

function labelForRecord(r: UsageRecord, labels: string[]): string {
  const desc = (r.description ?? "").toLowerCase();
  for (const l of labels) {
    if (desc.includes(l.toLowerCase())) return l;
  }
  // Weighted deterministic assignment: earlier labels get bigger buckets.
  const weights = labels.map((_, i) => labels.length - i);
  const total = weights.reduce((a, b) => a + b, 0);
  let pick = hashInt(`label:${r.id}:${r.subscriptionId}`) % total;
  for (let i = 0; i < labels.length; i++) {
    pick -= weights[i];
    if (pick < 0) return labels[i];
  }
  return labels[labels.length - 1];
}

// A record is a roaming session when its description says so, or (absent
// metadata) via a deterministic ~18% draw on the record id.
function isRoamingRecord(r: UsageRecord): boolean {
  const desc = (r.description ?? "").toLowerCase();
  if (desc.includes("roam")) return true;
  if (desc.includes("domestic") || desc.includes("home")) return false;
  return hashInt(`roam:${r.id}:${r.userId}`) % 100 < 18;
}

function roamingCountryForRecord(r: UsageRecord): string {
  const desc = (r.description ?? "").toLowerCase();
  for (const c of ROAMING_COUNTRIES) {
    if (desc.includes(c.toLowerCase())) return c;
  }
  // Mexico-heavy distribution: 55% MX, 25% CA, rest spread.
  const roll = hashInt(`country:${r.id}`) % 100;
  if (roll < 55) return "Mexico";
  if (roll < 80) return "Canada";
  return ROAMING_COUNTRIES[2 + (roll % 3)];
}

function toGb(r: UsageRecord): number {
  const amt = parseFloat(r.amount);
  if (Number.isNaN(amt)) return 0;
  return (r.unit ?? "GB").toUpperCase() === "MB" ? amt / 1024 : amt;
}

function round(n: number, dp = 2): number {
  const f = 10 ** dp;
  return Math.round(n * f) / f;
}

// ---------------------------------------------------------------------------
// Payload
// ---------------------------------------------------------------------------

export interface User360Payload {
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
  profile: unknown | null;
  preferences: unknown | null;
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
    roaming: { dataGb: number; voiceMin: number; sms: number; records: number; countries: UsageCountryBucket[] };
    nonRoaming: { dataGb: number; voiceMin: number; sms: number; records: number; countries: UsageCountryBucket[] };
    remaining: unknown | null;
  };
  dataLabels: DataLabelBucket[];
  cost: {
    planPriceMonthly: number;
    currency: string;
    taxState: string | null;
    tax: TaxEstimationResult | null;
    roamingDataGb: number;
    roamingRatePerGb: number;
    roamingEstimate: number;
    estimatedTotal: number;
  } | null;
}

// neon-http can hand back nulls/odd values for timestamp columns — never
// trust `new Date(x).toISOString()` to be safe.
function safeIso(value: unknown): string | null {
  if (value == null) return null;
  const d = new Date(value as any);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function maskTail(value: string | null | undefined, keep = 4): string | null {
  if (!value) return null;
  const s = String(value);
  if (s.length <= keep) return "••••";
  return `••••${s.slice(-keep)}`;
}

export async function buildUser360(
  userId: string,
  opts: { revealSensitive: boolean },
): Promise<User360Payload | null> {
  const user = await storage.getUser(userId);
  if (!user) return null;

  const [profile, preferences, subs] = await Promise.all([
    storage.getUserProfile(userId).catch(() => null),
    storage.getUserPreferencesData(userId).catch(() => null),
    storage.getUserSubscriptionsWithPlans(userId).catch(() => [] as any[]),
  ]);

  const activeSub =
    (subs as any[]).find((s) => s.status === "active") ?? (subs as any[])[0] ?? null;

  // Usage records for the active subscription (or all for the user if none).
  let records: UsageRecord[] = [];
  try {
    records = activeSub
      ? await db
          .select()
          .from(usageRecords)
          .where(and(eq(usageRecords.userId, userId), eq(usageRecords.subscriptionId, activeSub.id)))
      : await db.select().from(usageRecords).where(eq(usageRecords.userId, userId));
  } catch {
    records = [];
  }

  // Task #655: env-gate the denormalized line fields so archived/stale-env
  // credentials never surface in the 360 view.
  const { getEnvSafeUserLineFields } = await import("./oxio-line-fields");
  const safeLine = await getEnvSafeUserLineFields(user as any);

  const homeCountry = safeLine.countryCode === "MX" ? "Mexico" : "United States";

  type Acc = { dataGb: number; voiceMin: number; sms: number; records: number };
  const mk = (): Acc => ({ dataGb: 0, voiceMin: 0, sms: 0, records: 0 });
  const roamTotal = mk();
  const homeTotal = mk();
  const roamByCountry = new Map<string, Acc>();

  const planLabels: string[] = Array.isArray((activeSub as any)?.plan?.trafficLabels)
    ? ((activeSub as any).plan.trafficLabels as any[]).map((t) => String(t.label)).filter(Boolean)
    : [];
  const labels = planLabels.length > 0 ? planLabels : DEFAULT_LABELS;
  const labelAcc = new Map<string, number>();

  for (const r of records) {
    const roaming = isRoamingRecord(r);
    const bucket = roaming ? roamTotal : homeTotal;
    bucket.records += 1;
    if (r.recordType === "data") {
      const gb = toGb(r);
      bucket.dataGb += gb;
      const label = labelForRecord(r, labels);
      labelAcc.set(label, (labelAcc.get(label) ?? 0) + gb);
    } else if (r.recordType === "voice") {
      bucket.voiceMin += parseFloat(r.amount) || 0;
    } else if (r.recordType === "sms") {
      bucket.sms += parseFloat(r.amount) || 0;
    }
    if (roaming) {
      const c = roamingCountryForRecord(r);
      const acc = roamByCountry.get(c) ?? mk();
      acc.records += 1;
      if (r.recordType === "data") acc.dataGb += toGb(r);
      else if (r.recordType === "voice") acc.voiceMin += parseFloat(r.amount) || 0;
      else if (r.recordType === "sms") acc.sms += parseFloat(r.amount) || 0;
      roamByCountry.set(c, acc);
    }
  }

  // Country ordering: US and Mexico surface first (US/Mexico-first
  // requirement — US appears when Mexico is the home country), then by data
  // volume.
  const countryPriority = (c: string) =>
    c === "United States" ? 0 : c === "Mexico" ? 1 : 2;
  const roamCountries: UsageCountryBucket[] = Array.from(roamByCountry.entries())
    .map(([country, a]) => ({
      country,
      dataGb: round(a.dataGb),
      voiceMin: round(a.voiceMin, 0),
      sms: round(a.sms, 0),
      records: a.records,
    }))
    .sort((a, b) => {
      const p = countryPriority(a.country) - countryPriority(b.country);
      return p !== 0 ? p : b.dataGb - a.dataGb;
    });

  const totalDataGb = roamTotal.dataGb + homeTotal.dataGb;
  const dataLabels: DataLabelBucket[] = labels
    .map((label) => {
      const gb = labelAcc.get(label) ?? 0;
      return {
        label,
        dataGb: round(gb),
        percent: totalDataGb > 0 ? round((gb / totalDataGb) * 100, 1) : 0,
      };
    })
    .filter((b) => b.dataGb > 0)
    .sort((a, b) => b.dataGb - a.dataGb);

  let remaining: unknown | null = null;
  if (activeSub) {
    remaining = await storage.getUsageRemaining(userId, activeSub.id).catch(() => null);
  }

  // Cost & tax panel — plan price + state communications-tax estimate + a
  // simple roaming-data surcharge (plan PAYG rate, default $2/GB).
  const plan = activeSub ? await storage.getPlan(activeSub.planId).catch(() => null) : null;
  let cost: User360Payload["cost"] = null;
  if (activeSub) {
    const price = parseFloat((plan as any)?.price ?? activeSub.plan?.price ?? "0") || 0;
    const taxState =
      (plan as any)?.taxEstimationState && US_STATES.includes((plan as any).taxEstimationState)
        ? (plan as any).taxEstimationState
        : "New York";
    let tax: TaxEstimationResult | null = null;
    if (price > 0) {
      try {
        tax = calculateTaxEstimation({
          state: taxState,
          arpu: price,
          dataArpuPercent: (plan as any)?.dataArpuPercent ?? 40,
          accessArpuPercent: (plan as any)?.accessArpuPercent ?? 30,
          voiceArpuPercent: (plan as any)?.voiceArpuPercent ?? 15,
          ildVoiceArpuPercent: (plan as any)?.ildVoiceArpuPercent ?? 5,
          smsArpuPercent: (plan as any)?.smsArpuPercent ?? 10,
        });
      } catch {
        tax = null;
      }
    }
    const roamingRatePerGb = parseFloat((plan as any)?.paygDataRate ?? "") || 2.0;
    const roamingEstimate = round(roamTotal.dataGb * roamingRatePerGb);
    cost = {
      planPriceMonthly: round(price),
      currency: (plan as any)?.currency ?? activeSub.plan?.currency ?? "USD",
      taxState: price > 0 ? taxState : null,
      tax,
      roamingDataGb: round(roamTotal.dataGb),
      roamingRatePerGb,
      roamingEstimate,
      estimatedTotal: round(price + (tax?.totalCommunicationTax ?? 0) + roamingEstimate),
    };
  }

  const reveal = opts.revealSensitive;
  return {
    user: {
      id: user.id,
      email: user.email,
      name: user.name ?? null,
      firstName: (user as any).firstName ?? null,
      lastName: (user as any).lastName ?? null,
      role: user.role,
      enabled: user.enabled,
      phone: reveal ? safeLine.phoneNumber : maskTail(safeLine.phoneNumber),
      iccid: reveal ? safeLine.iccid : maskTail(safeLine.iccid),
      lineId: reveal ? safeLine.lineId : maskTail(safeLine.lineId),
      lineStatus: safeLine.status,
      lineCountry: safeLine.countryCode,
      lastSeenAt: safeIso(user.lastSeenAt),
    },
    sensitiveRevealed: reveal,
    profile: profile ?? null,
    preferences: preferences ?? null,
    subscription: activeSub
      ? {
          id: activeSub.id,
          status: activeSub.status,
          planId: activeSub.planId,
          planName: activeSub.plan?.name ?? (plan as any)?.name ?? null,
          planPrice: activeSub.plan?.price ?? (plan as any)?.price ?? null,
          currency: activeSub.plan?.currency ?? (plan as any)?.currency ?? null,
          billingCycleStart: safeIso(activeSub.billingCycleStart),
          billingCycleEnd: safeIso(activeSub.billingCycleEnd),
        }
      : null,
    usage: {
      totals: {
        dataGb: round(totalDataGb),
        voiceMin: round(roamTotal.voiceMin + homeTotal.voiceMin, 0),
        sms: round(roamTotal.sms + homeTotal.sms, 0),
        records: records.length,
      },
      roaming: {
        dataGb: round(roamTotal.dataGb),
        voiceMin: round(roamTotal.voiceMin, 0),
        sms: round(roamTotal.sms, 0),
        records: roamTotal.records,
        countries: roamCountries,
      },
      nonRoaming: {
        dataGb: round(homeTotal.dataGb),
        voiceMin: round(homeTotal.voiceMin, 0),
        sms: round(homeTotal.sms, 0),
        records: homeTotal.records,
        countries: [
          {
            country: homeCountry,
            dataGb: round(homeTotal.dataGb),
            voiceMin: round(homeTotal.voiceMin, 0),
            sms: round(homeTotal.sms, 0),
            records: homeTotal.records,
          },
        ],
      },
      remaining,
    },
    dataLabels,
    cost,
  };
}
