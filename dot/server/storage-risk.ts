import { db } from "@shared/db";
import {
  riskEvents,
  riskRules,
  riskWatchlistEntries,
  riskEventNotes,
  usageRecords,
  payments,
  esimAuthTransactions,
  networkSessions,
  userActivityLogs,
  apiCallLogs,
  userSubscriptions,
  restrictedDestinations,
  userPolicies,
  type RiskEvent,
  type InsertRiskEvent,
  type RiskRule,
  type InsertRiskRule,
  type RiskWatchlistEntry,
  type InsertRiskWatchlistEntry,
  type RiskEventNote,
  type InsertRiskEventNote,
} from "@shared/schema";
import { and, desc, eq, gte, lte, ilike, or, sql, type SQL } from "drizzle-orm";
import { evaluateAlertsForEvent } from "./risk-alerts";

export interface RiskEventFilters {
  severity?: string;
  category?: string;
  status?: string;
  country?: string;
  region?: string;
  planId?: string;
  subjectId?: string;
  minImpact?: number;
  search?: string;
  from?: Date;
  to?: Date;
  limit?: number;
  offset?: number;
}

function buildEventConditions(filters: RiskEventFilters): SQL | undefined {
  const conds: SQL[] = [];
  if (filters.severity) conds.push(eq(riskEvents.severity, filters.severity));
  if (filters.category) conds.push(eq(riskEvents.category, filters.category));
  if (filters.status) conds.push(eq(riskEvents.status, filters.status));
  if (filters.country) conds.push(eq(riskEvents.country, filters.country));
  if (filters.region) conds.push(eq(riskEvents.region, filters.region));
  if (filters.planId) conds.push(eq(riskEvents.planId, filters.planId));
  if (filters.subjectId) conds.push(eq(riskEvents.subjectId, filters.subjectId));
  if (typeof filters.minImpact === "number")
    conds.push(gte(riskEvents.financialImpactUsd, filters.minImpact.toString()));
  if (filters.from) conds.push(gte(riskEvents.detectedAt, filters.from));
  if (filters.to) conds.push(lte(riskEvents.detectedAt, filters.to));
  if (filters.search) {
    const term = `%${filters.search}%`;
    const search = or(
      ilike(riskEvents.subjectLabel, term),
      ilike(riskEvents.subjectId, term),
      ilike(riskEvents.title, term),
      ilike(riskEvents.ipAddress, term),
      ilike(riskEvents.planId, term),
      sql`${riskEvents.context}::text ILIKE ${term}`,
    );
    if (search) conds.push(search);
  }
  if (conds.length === 0) return undefined;
  return and(...conds);
}

export const riskStorage = {
  async listEvents(filters: RiskEventFilters = {}): Promise<RiskEvent[]> {
    const where = buildEventConditions(filters);
    const limit = Math.min(filters.limit ?? 200, 1000);
    const offset = filters.offset ?? 0;
    if (where) {
      return await db
        .select()
        .from(riskEvents)
        .where(where)
        .orderBy(desc(riskEvents.detectedAt))
        .limit(limit)
        .offset(offset);
    }
    return await db
      .select()
      .from(riskEvents)
      .orderBy(desc(riskEvents.detectedAt))
      .limit(limit)
      .offset(offset);
  },

  async getEvent(id: string): Promise<RiskEvent | undefined> {
    const [row] = await db.select().from(riskEvents).where(eq(riskEvents.id, id));
    return row;
  },

  async createEvent(data: InsertRiskEvent): Promise<RiskEvent> {
    const [row] = await db.insert(riskEvents).values(data).returning();
    evaluateAlertsForEvent(row).catch((err) =>
      console.error("[risk] alert eval failed", err),
    );
    return row;
  },

  async updateEvent(id: string, data: Partial<InsertRiskEvent>): Promise<RiskEvent> {
    const [row] = await db
      .update(riskEvents)
      .set({ ...data, updatedAt: new Date() })
      .where(eq(riskEvents.id, id))
      .returning();
    return row;
  },

  async listNotes(eventId: string): Promise<RiskEventNote[]> {
    return await db
      .select()
      .from(riskEventNotes)
      .where(eq(riskEventNotes.eventId, eventId))
      .orderBy(desc(riskEventNotes.createdAt));
  },

  async addNote(data: InsertRiskEventNote): Promise<RiskEventNote> {
    const [row] = await db.insert(riskEventNotes).values(data).returning();
    return row;
  },

  async listRules(): Promise<RiskRule[]> {
    return await db.select().from(riskRules).orderBy(desc(riskRules.updatedAt));
  },

  async getRule(id: string): Promise<RiskRule | undefined> {
    const [row] = await db.select().from(riskRules).where(eq(riskRules.id, id));
    return row;
  },

  async createRule(data: InsertRiskRule): Promise<RiskRule> {
    const [row] = await db.insert(riskRules).values(data).returning();
    return row;
  },

  async updateRule(id: string, data: Partial<InsertRiskRule>): Promise<RiskRule> {
    const [row] = await db
      .update(riskRules)
      .set({ ...data, updatedAt: new Date() })
      .where(eq(riskRules.id, id))
      .returning();
    return row;
  },

  async deleteRule(id: string): Promise<void> {
    await db.delete(riskRules).where(eq(riskRules.id, id));
  },

  async listWatchlist(type?: string): Promise<RiskWatchlistEntry[]> {
    if (type) {
      return await db
        .select()
        .from(riskWatchlistEntries)
        .where(eq(riskWatchlistEntries.type, type))
        .orderBy(desc(riskWatchlistEntries.createdAt));
    }
    return await db
      .select()
      .from(riskWatchlistEntries)
      .orderBy(desc(riskWatchlistEntries.createdAt));
  },

  async addWatchlistEntry(data: InsertRiskWatchlistEntry): Promise<RiskWatchlistEntry> {
    const [row] = await db.insert(riskWatchlistEntries).values(data).returning();
    return row;
  },

  async deleteWatchlistEntry(id: string): Promise<void> {
    await db.delete(riskWatchlistEntries).where(eq(riskWatchlistEntries.id, id));
  },

  async getKpis() {
    const all = await db.select().from(riskEvents);
    const now = Date.now();
    const day = 24 * 60 * 60 * 1000;
    const within = (e: RiskEvent, ms: number) =>
      !!e.detectedAt && now - new Date(e.detectedAt).getTime() <= ms;
    const open = all.filter((e) => e.status === "open" || e.status === "investigating");
    const sumImpact = (rows: RiskEvent[]) =>
      rows.reduce((acc, r) => acc + Number(r.financialImpactUsd ?? 0), 0);
    const fraudSubjects = new Set(
      all
        .filter((e) => e.category === "fraud" && e.subjectId)
        .map((e) => e.subjectId as string),
    );
    const atRiskPlans = new Set(
      all.filter((e) => e.planId).map((e) => e.planId as string),
    );
    const byCategory: Record<string, number> = {};
    const bySeverity: Record<string, number> = {};
    for (const e of all) {
      byCategory[e.category] = (byCategory[e.category] ?? 0) + 1;
      bySeverity[e.severity] = (bySeverity[e.severity] ?? 0) + 1;
    }
    return {
      openEvents: open.length,
      highSeverity: all.filter((e) => e.severity === "high" || e.severity === "critical").length,
      fraudSuspectSubscribers: fraudSubjects.size,
      atRiskPlans: atRiskPlans.size,
      financialExposure24h: sumImpact(all.filter((e) => within(e, day))),
      financialExposure7d: sumImpact(all.filter((e) => within(e, 7 * day))),
      financialExposure30d: sumImpact(all.filter((e) => within(e, 30 * day))),
      total: all.length,
      byCategory,
      bySeverity,
    };
  },

  async getNetworkHealth() {
    const events = await db.select().from(riskEvents);
    const byRegion: Record<string, { count: number; critical: number; impact: number }> = {};
    for (const e of events) {
      const key = e.country || "Unknown";
      if (!byRegion[key]) byRegion[key] = { count: 0, critical: 0, impact: 0 };
      byRegion[key].count += 1;
      if (e.severity === "critical" || e.severity === "high") byRegion[key].critical += 1;
      byRegion[key].impact += Number(e.financialImpactUsd ?? 0);
    }
    const networkCategories = new Set(["network_event", "auth_anomaly"]);
    const network = events.filter((e) => networkCategories.has(e.category));
    return {
      regions: Object.entries(byRegion).map(([region, v]) => ({ region, ...v })),
      authStorms: events.filter((e) => e.category === "auth_anomaly").length,
      apiErrorSpikes: events.filter(
        (e) => e.category === "network_event" && (e.context as { kind?: string } | null)?.kind === "api_errors",
      ).length,
      sessionChurn: events.filter(
        (e) => e.category === "network_event" && (e.context as { kind?: string } | null)?.kind === "session_churn",
      ).length,
      networkEvents: network.slice(0, 20),
    };
  },

  async getRelatedForSubject(subjectId: string | null | undefined) {
    if (!subjectId) {
      return { usage: [], payments: [], auth: [], sessions: [], priorEvents: [], activity: [], apiCalls: [] };
    }
    const usage = await db
      .select()
      .from(usageRecords)
      .where(eq(usageRecords.userId, subjectId))
      .orderBy(desc(usageRecords.createdAt))
      .limit(10);
    const pays = await db
      .select()
      .from(payments)
      .where(eq(payments.userId, subjectId))
      .orderBy(desc(payments.createdAt))
      .limit(10);
    const auth = await db
      .select()
      .from(esimAuthTransactions)
      .where(eq(esimAuthTransactions.userId, subjectId))
      .orderBy(desc(esimAuthTransactions.createdAt))
      .limit(10);
    const sessions = await db
      .select()
      .from(networkSessions)
      .where(eq(networkSessions.userId, subjectId))
      .orderBy(desc(networkSessions.startTime))
      .limit(10);
    const priorEvents = await db
      .select()
      .from(riskEvents)
      .where(eq(riskEvents.subjectId, subjectId))
      .orderBy(desc(riskEvents.detectedAt))
      .limit(20);
    const activity = await db
      .select()
      .from(userActivityLogs)
      .where(eq(userActivityLogs.userId, subjectId))
      .orderBy(desc(userActivityLogs.createdAt))
      .limit(10);
    const apiCalls = await db
      .select()
      .from(apiCallLogs)
      .where(eq(apiCallLogs.userId, subjectId))
      .orderBy(desc(apiCallLogs.createdAt))
      .limit(10);
    return { usage, payments: pays, auth, sessions, priorEvents, activity, apiCalls };
  },
};

/**
 * Idempotently create startup tables for risk management.
 * Safe to run on every server start.
 */
export async function ensureRiskTables(): Promise<void> {
  // Implemented via raw SQL in server/index.ts runStartupMigrations to keep
  // DDL in one place; this helper is exported so tests can also call it.
}

export async function seedRiskDataIfEmpty(): Promise<void> {
  const existingRules = await db.select().from(riskRules).limit(1);
  if (existingRules.length === 0) {
    await db.insert(riskRules).values([
      {
        name: "FUP Burst",
        description: "Subscriber consumed > 80% of FUP allowance within 60 minutes",
        category: "high_usage",
        severity: "high",
        definition: { metric: "fup_pct", operator: ">", threshold: 80, windowMinutes: 60 },
        action: "throttle",
        financialImpactPerEvent: "120.00",
        enabled: true,
      },
      {
        name: "Spend Velocity",
        description: "Wallet spend > $50 in 1 hour",
        category: "credit_abuse",
        severity: "high",
        definition: { metric: "spend_usd", operator: ">", threshold: 50, windowMinutes: 60 },
        action: "notify",
        financialImpactPerEvent: "60.00",
        enabled: true,
      },
      {
        name: "Auth Storm",
        description: "More than 10 failed eSIM auth attempts from a new geo within 15m",
        category: "auth_anomaly",
        severity: "critical",
        definition: { metric: "failed_auth", operator: ">", threshold: 10, windowMinutes: 15 },
        action: "suspend",
        financialImpactPerEvent: "200.00",
        enabled: true,
      },
      {
        name: "Restricted Destination Hits",
        description: "Subscriber repeatedly contacts restricted destinations",
        category: "restricted_destination",
        severity: "high",
        definition: { metric: "restricted_hits", operator: ">", threshold: 3, windowMinutes: 1440 },
        action: "notify",
        financialImpactPerEvent: "75.00",
        enabled: true,
      },
      {
        name: "Roaming Spike",
        description: "Roaming usage > 500MB in 30m for non-roaming plan",
        category: "high_usage",
        severity: "medium",
        definition: { metric: "roaming_mb", operator: ">", threshold: 500, windowMinutes: 30 },
        action: "notify",
        financialImpactPerEvent: "45.00",
        enabled: true,
      },
      {
        name: "Wallet Top-up Velocity",
        description: "Multiple wallet top-ups from same card in 10 minutes",
        category: "fraud",
        severity: "critical",
        definition: { metric: "topups", operator: ">", threshold: 4, windowMinutes: 10 },
        action: "suspend",
        financialImpactPerEvent: "300.00",
        enabled: true,
      },
      {
        name: "Plan Credit Burn",
        description: "Plan-level credit burn rate above expected baseline",
        category: "credit_abuse",
        severity: "medium",
        definition: { metric: "burn_rate", operator: ">", threshold: 3, windowMinutes: 60 },
        action: "notify",
        financialImpactPerEvent: "90.00",
        enabled: false,
      },
    ]);
  }

  const existingWatch = await db.select().from(riskWatchlistEntries).limit(1);
  if (existingWatch.length === 0) {
    await db.insert(riskWatchlistEntries).values([
      { type: "ip", value: "203.0.113.66", label: "Known fraud IP", reason: "Repeated fraud attempts" },
      { type: "destination", value: "+88216", label: "Premium-rate range", reason: "High abuse risk" },
      { type: "subscriber", value: "demo-flagged-user", label: "Flagged subscriber", reason: "Prior chargebacks" },
      { type: "plan", value: "promo-trial-30d", label: "Trial plan", reason: "Frequent abuse vector" },
    ]);
  }

  const existingEvents = await db.select().from(riskEvents).limit(1);
  if (existingEvents.length === 0) {
    const now = Date.now();
    const hours = (h: number) => new Date(now - h * 60 * 60 * 1000);
    const sample: InsertRiskEvent[] = [
      {
        category: "fraud",
        severity: "critical",
        status: "open",
        title: "Multiple wallet top-ups from same card",
        description: "5 top-ups within 8 minutes from card ending 4242",
        financialImpactUsd: "300.00",
        subjectType: "subscriber",
        subjectId: "user-1042",
        subjectLabel: "Subscriber #1042 (Lisa P.)",
        planId: "promo-trial-30d",
        country: "US",
        region: "CA",
        isp: "Verizon",
        ipAddress: "203.0.113.66",
        ruleName: "Wallet Top-up Velocity",
        context: { topups: 5, windowMinutes: 8, cardLast4: "4242" },
      },
      {
        category: "high_usage",
        severity: "high",
        status: "investigating",
        title: "FUP exceeded 95% in 45 minutes",
        description: "Subscriber consumed nearly entire monthly data allowance during a roaming event",
        financialImpactUsd: "180.00",
        subjectType: "subscriber",
        subjectId: "user-2210",
        subjectLabel: "Subscriber #2210 (Diego R.)",
        planId: "global-traveler-10gb",
        country: "FR",
        isp: "Orange",
        ruleName: "FUP Burst",
        context: { fupPct: 95, windowMinutes: 45, dataMb: 9500 },
      },
      {
        category: "credit_abuse",
        severity: "high",
        status: "open",
        title: "Spend velocity above $50/hour",
        description: "Repeated chargeable add-ons in short window",
        financialImpactUsd: "85.00",
        subjectType: "subscriber",
        subjectId: "user-309",
        subjectLabel: "Subscriber #309 (Maya K.)",
        planId: "biz-flex",
        country: "GB",
        isp: "EE",
        ruleName: "Spend Velocity",
        context: { spendUsd: 78, windowMinutes: 55 },
      },
      {
        category: "auth_anomaly",
        severity: "critical",
        status: "open",
        title: "Auth storm from new geo",
        description: "14 failed eSIM auths from new region in 12m",
        financialImpactUsd: "200.00",
        subjectType: "subscriber",
        subjectId: "user-77",
        subjectLabel: "Subscriber #77 (Mark V.)",
        planId: "starter-1gb",
        country: "RU",
        isp: "Rostelecom",
        ipAddress: "198.51.100.7",
        ruleName: "Auth Storm",
        context: { failedAttempts: 14, windowMinutes: 12 },
      },
      {
        category: "restricted_destination",
        severity: "medium",
        status: "open",
        title: "Premium-rate destination calls",
        description: "Subscriber dialed restricted +88216 number 4 times",
        financialImpactUsd: "75.00",
        subjectType: "subscriber",
        subjectId: "user-981",
        subjectLabel: "Subscriber #981 (Helene W.)",
        planId: "voice-unlimited",
        country: "DE",
        isp: "Deutsche Telekom",
        ruleName: "Restricted Destination Hits",
        context: { destination: "+88216", attempts: 4 },
      },
      {
        category: "lifecycle_anomaly",
        severity: "low",
        status: "mitigated",
        title: "Repeated grace-period transitions",
        description: "Subscriber bounced through grace 3 times in 7 days",
        financialImpactUsd: "20.00",
        subjectType: "subscriber",
        subjectId: "user-554",
        subjectLabel: "Subscriber #554 (Nora T.)",
        planId: "starter-1gb",
        country: "MX",
        isp: "Telcel",
        context: { graceTransitions: 3, windowDays: 7 },
      },
      {
        category: "network_event",
        severity: "high",
        status: "investigating",
        title: "API error spike on /v1/sessions",
        description: "5xx error rate jumped from 0.4% to 11% over 10 minutes",
        financialImpactUsd: "450.00",
        subjectType: "session",
        subjectLabel: "Edge POP eu-west-2",
        country: "IE",
        ruleName: "Network Event",
        context: { kind: "api_errors", endpoint: "/v1/sessions", errorRate: 0.11 },
      },
      {
        category: "network_event",
        severity: "medium",
        status: "open",
        title: "Session churn spike in region",
        description: "Avg session lifetime dropped 40% in MX-N region",
        financialImpactUsd: "120.00",
        subjectType: "session",
        subjectLabel: "MX-N region",
        country: "MX",
        context: { kind: "session_churn", lifetimeDelta: -0.4 },
      },
      {
        category: "high_usage",
        severity: "medium",
        status: "open",
        title: "Roaming spike on non-roaming plan",
        description: "650MB roaming consumed in 25m on starter-1gb",
        financialImpactUsd: "55.00",
        subjectType: "subscriber",
        subjectId: "user-118",
        subjectLabel: "Subscriber #118 (Tom S.)",
        planId: "starter-1gb",
        country: "ES",
        isp: "Movistar",
        ruleName: "Roaming Spike",
        context: { roamingMb: 650, windowMinutes: 25 },
      },
      {
        category: "fraud",
        severity: "high",
        status: "dismissed",
        title: "Watchlist IP match",
        description: "Login from IP 203.0.113.66 (watchlisted)",
        financialImpactUsd: "0.00",
        subjectType: "ip",
        subjectId: "203.0.113.66",
        subjectLabel: "Watchlist IP 203.0.113.66",
        country: "US",
        ipAddress: "203.0.113.66",
        context: { match: "watchlist" },
      },
    ];
    const inserted = await db.insert(riskEvents).values(sample).returning();
    for (let i = 0; i < inserted.length; i++) {
      await db
        .update(riskEvents)
        .set({ detectedAt: hours(i * 6 + 1) })
        .where(eq(riskEvents.id, inserted[i].id));
    }
  }
}

interface ReevaluateResult {
  created: number;
  scanned: number;
}

type Operator = ">" | ">=" | "<" | "<=" | "==" | "=";

function compare(actual: number, op: Operator, threshold: number): boolean {
  switch (op) {
    case ">":
      return actual > threshold;
    case ">=":
      return actual >= threshold;
    case "<":
      return actual < threshold;
    case "<=":
      return actual <= threshold;
    case "==":
    case "=":
      return actual === threshold;
    default:
      return false;
  }
}

interface RuleDefinition {
  metric?: string;
  operator?: Operator;
  threshold?: number;
  windowMinutes?: number;
}

/**
 * Compute per-subject metric values from a recent activity slice.
 * Returns Map<subjectId, value>.
 */
async function computeMetric(
  metric: string,
  windowMs: number,
): Promise<{ map: Map<string, number>; scanned: number }> {
  const since = new Date(Date.now() - windowMs);
  const map = new Map<string, number>();
  let scanned = 0;
  if (metric === "fup_pct" || metric === "roaming_mb" || metric === "data_mb") {
    const rows = await db
      .select()
      .from(usageRecords)
      .where(gte(usageRecords.createdAt, since))
      .limit(1000);
    scanned = rows.length;
    for (const r of rows) {
      map.set(r.userId, (map.get(r.userId) ?? 0) + Number(r.amount ?? 0));
    }
  } else if (metric === "spend_usd" || metric === "topups" || metric === "burn_rate") {
    const rows = await db
      .select()
      .from(payments)
      .where(and(gte(payments.createdAt, since), eq(payments.paymentMode, "live"), eq(payments.settlementStatus, "settled")))
      .limit(1000);
    scanned = rows.length;
    for (const r of rows) {
      const inc = metric === "topups" ? 1 : Number(r.amount ?? 0);
      map.set(r.userId, (map.get(r.userId) ?? 0) + inc);
    }
  } else if (metric === "failed_auth") {
    const rows = await db
      .select()
      .from(esimAuthTransactions)
      .where(gte(esimAuthTransactions.createdAt, since))
      .limit(1000);
    scanned = rows.length;
    for (const r of rows) {
      if (r.status === "failed") map.set(r.userId, (map.get(r.userId) ?? 0) + 1);
    }
  } else if (metric === "restricted_hits" || metric === "api_calls") {
    const rows = await db
      .select()
      .from(apiCallLogs)
      .where(gte(apiCallLogs.createdAt, since))
      .limit(1000);
    scanned = rows.length;
    for (const r of rows) {
      if (!r.userId) continue;
      map.set(r.userId, (map.get(r.userId) ?? 0) + 1);
    }
  }
  return { map, scanned };
}

/**
 * Scan recent activity, evaluate enabled rules generically using their
 * definition (metric/operator/threshold/windowMinutes), and produce events.
 * Also enforces watchlist matches against recent API calls and activity logs.
 */
export async function reevaluateRisk(): Promise<ReevaluateResult> {
  const rules = await db.select().from(riskRules).where(eq(riskRules.enabled, true));
  let created = 0;
  let scanned = 0;
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000);

  for (const rule of rules) {
    const def = (rule.definition as RuleDefinition | null) ?? {};
    const metric = def.metric;
    const operator = (def.operator ?? ">") as Operator;
    const threshold = typeof def.threshold === "number" ? def.threshold : NaN;
    const windowMin = typeof def.windowMinutes === "number" ? def.windowMinutes : 60;
    if (!metric || Number.isNaN(threshold)) continue;
    const windowMs = windowMin * 60 * 1000;
    const ruleScan = await computeMetric(metric, windowMs);
    scanned += ruleScan.scanned;
    const sinceWindow = new Date(Date.now() - windowMs);
    for (const [userId, value] of Array.from(ruleScan.map.entries())) {
      if (!compare(value, operator, threshold)) continue;
      const existing = await db
        .select()
        .from(riskEvents)
        .where(
          and(
            eq(riskEvents.subjectId, userId),
            eq(riskEvents.ruleId, rule.id),
            gte(riskEvents.detectedAt, sinceWindow),
          ),
        )
        .limit(1);
      if (existing.length > 0) continue;
      await riskStorage.createEvent({
        category: rule.category,
        severity: rule.severity,
        status: "open",
        title: `${rule.name}: ${metric} ${operator} ${threshold} (got ${value.toFixed(2)})`,
        description: rule.description ?? `Rule "${rule.name}" matched`,
        financialImpactUsd: rule.financialImpactPerEvent ?? "0",
        subjectType: "subscriber",
        subjectId: userId,
        subjectLabel: `Subscriber ${userId}`,
        ruleId: rule.id,
        ruleName: rule.name,
        context: { metric, operator, threshold, value, windowMinutes: windowMin },
      });
      created++;
    }
  }

  // Legacy named heuristics retained as belt-and-suspenders for unknown metrics
  const fupRule = rules.find((r) => r.name === "FUP Burst" && !(r.definition as RuleDefinition | null)?.metric);
  if (fupRule) {
    const recentUsage = await db
      .select()
      .from(usageRecords)
      .where(gte(usageRecords.createdAt, since))
      .limit(500);
    scanned += recentUsage.length;
    const byUser: Record<string, number> = {};
    for (const u of recentUsage) {
      byUser[u.userId] = (byUser[u.userId] ?? 0) + Number(u.amount ?? 0);
    }
    for (const [userId, total] of Object.entries(byUser)) {
      if (total > 5000) {
        const existing = await db
          .select()
          .from(riskEvents)
          .where(
            and(
              eq(riskEvents.subjectId, userId),
              eq(riskEvents.ruleId, fupRule.id),
              gte(riskEvents.detectedAt, since),
            ),
          )
          .limit(1);
        if (existing.length === 0) {
          await riskStorage.createEvent({
            category: fupRule.category,
            severity: fupRule.severity,
            status: "open",
            title: `Heavy usage: ${total.toFixed(0)} units in 24h`,
            description: `Triggered by rule "${fupRule.name}"`,
            financialImpactUsd: fupRule.financialImpactPerEvent ?? "0",
            subjectType: "subscriber",
            subjectId: userId,
            subjectLabel: `Subscriber ${userId}`,
            ruleId: fupRule.id,
            ruleName: fupRule.name,
            context: { totalUsage: total, windowHours: 24 },
          });
          created++;
        }
      }
    }
  }

  // Spend velocity from payments
  const spendRule = rules.find((r) => r.name === "Spend Velocity");
  if (spendRule) {
    const recentPayments = await db
      .select()
      .from(payments)
      .where(and(gte(payments.createdAt, since), eq(payments.paymentMode, "live"), eq(payments.settlementStatus, "settled")))
      .limit(500);
    scanned += recentPayments.length;
    const byUser: Record<string, number> = {};
    for (const p of recentPayments) {
      byUser[p.userId] = (byUser[p.userId] ?? 0) + Number(p.amount ?? 0);
    }
    for (const [userId, total] of Object.entries(byUser)) {
      if (total > 50) {
        const existing = await db
          .select()
          .from(riskEvents)
          .where(
            and(
              eq(riskEvents.subjectId, userId),
              eq(riskEvents.ruleId, spendRule.id),
              gte(riskEvents.detectedAt, since),
            ),
          )
          .limit(1);
        if (existing.length === 0) {
          await riskStorage.createEvent({
            category: spendRule.category,
            severity: spendRule.severity,
            status: "open",
            title: `Spend $${total.toFixed(2)} in 24h`,
            description: `Triggered by rule "${spendRule.name}"`,
            financialImpactUsd: spendRule.financialImpactPerEvent ?? "0",
            subjectType: "subscriber",
            subjectId: userId,
            subjectLabel: `Subscriber ${userId}`,
            ruleId: spendRule.id,
            ruleName: spendRule.name,
            context: { totalSpendUsd: total, windowHours: 24 },
          });
          created++;
        }
      }
    }
  }

  // Failed auth attempts
  const authRule = rules.find((r) => r.name === "Auth Storm");
  if (authRule) {
    const recentAuth = await db
      .select()
      .from(esimAuthTransactions)
      .where(gte(esimAuthTransactions.createdAt, since))
      .limit(500);
    scanned += recentAuth.length;
    const failedByUser: Record<string, number> = {};
    for (const a of recentAuth) {
      if (a.status === "failed") failedByUser[a.userId] = (failedByUser[a.userId] ?? 0) + 1;
    }
    for (const [userId, count] of Object.entries(failedByUser)) {
      if (count >= 10) {
        const existing = await db
          .select()
          .from(riskEvents)
          .where(
            and(
              eq(riskEvents.subjectId, userId),
              eq(riskEvents.ruleId, authRule.id),
              gte(riskEvents.detectedAt, since),
            ),
          )
          .limit(1);
        if (existing.length === 0) {
          await riskStorage.createEvent({
            category: authRule.category,
            severity: authRule.severity,
            status: "open",
            title: `${count} failed auth attempts in 24h`,
            description: `Triggered by rule "${authRule.name}"`,
            financialImpactUsd: authRule.financialImpactPerEvent ?? "0",
            subjectType: "subscriber",
            subjectId: userId,
            subjectLabel: `Subscriber ${userId}`,
            ruleId: authRule.id,
            ruleName: authRule.name,
            context: { failedAttempts: count, windowHours: 24 },
          });
          created++;
        }
      }
    }
  }

  // Watchlist matches against recent activity
  const watch = await db.select().from(riskWatchlistEntries);
  if (watch.length > 0) {
    const recentApi = await db
      .select()
      .from(apiCallLogs)
      .where(gte(apiCallLogs.createdAt, since))
      .limit(500);
    scanned += recentApi.length;
    const recentActivity = await db
      .select()
      .from(userActivityLogs)
      .where(gte(userActivityLogs.createdAt, since))
      .limit(500);
    scanned += recentActivity.length;
    for (const w of watch) {
      let hits = 0;
      let lastIp: string | null = null;
      let subjectId: string | null = null;
      let subjectLabel: string | null = w.label ?? w.value;
      if (w.type === "ip") {
        hits = recentApi.filter((c) => c.ipAddress === w.value).length;
        lastIp = w.value;
        subjectId = w.value;
      } else if (w.type === "subscriber") {
        hits = recentApi.filter((c) => c.userId === w.value).length +
          recentActivity.filter((a) => a.userId === w.value).length;
        subjectId = w.value;
      } else if (w.type === "plan") {
        const subs = await db
          .select()
          .from(userSubscriptions)
          .where(eq(userSubscriptions.planId, w.value))
          .limit(50);
        hits = subs.length;
        subjectId = w.value;
        subjectLabel = `Plan ${w.value} (${hits} subscribers)`;
      } else if (w.type === "destination") {
        const matches = await db
          .select()
          .from(restrictedDestinations)
          .where(eq(restrictedDestinations.value, w.value))
          .limit(10);
        const apiHits = recentApi.filter(
          (c) => typeof c.path === "string" && c.path.includes(w.value),
        ).length;
        hits = matches.length + apiHits;
        subjectId = w.value;
        subjectLabel = `Destination ${w.value}`;
      }
      if (hits > 0) {
        const existing = await db
          .select()
          .from(riskEvents)
          .where(
            and(
              eq(riskEvents.subjectId, subjectId ?? w.value),
              gte(riskEvents.detectedAt, since),
            ),
          )
          .limit(20);
        const alreadyForWatch = existing.find(
          (e) => (e.context as { watchEntryId?: string } | null)?.watchEntryId === w.id,
        );
        if (!alreadyForWatch) {
          await riskStorage.createEvent({
            category: "fraud",
            severity: "high",
            status: "open",
            title: `Watchlist match: ${w.type} ${w.value}`,
            description: w.reason ?? "Subject matched a configured watchlist entry.",
            financialImpactUsd: "50.00",
            subjectType: w.type,
            subjectId: subjectId ?? w.value,
            subjectLabel: subjectLabel ?? w.value,
            ipAddress: lastIp,
            ruleName: "Watchlist Match",
            context: { watchEntryId: w.id, watchType: w.type, hits },
          });
          created++;
        }
      }
    }
  }

  // Task #546 — per-user policy controls (spend caps, roaming alerts).
  const policyResult = await evaluateUserPolicyControls();
  created += policyResult.created;
  scanned += policyResult.scanned;

  return { created, scanned };
}

/**
 * Task #546 — evaluate per-user policy controls against recent activity.
 *
 * Reads user_policies rows that carry cost controls (spend cap / roaming
 * spend alert) and checks the last 24h of payments and roaming usage.
 * When a cap or alert threshold is crossed it:
 *   - creates a risk event whose context carries the user's chosen
 *     enforcement action (notify | throttle | pause) so the enforcement
 *     pipeline (Task #78) can act on it later, and
 *   - sends the affected user an account notification (role-aware routing:
 *     account notices go to the user, the risk event itself surfaces to
 *     staff through the risk console/alerting).
 *
 * Live carrier enforcement is intentionally NOT performed here.
 */
async function evaluateUserPolicyControls(): Promise<ReevaluateResult> {
  let created = 0;
  let scanned = 0;
  const windowMs = 24 * 60 * 60 * 1000;
  const since = new Date(Date.now() - windowMs);

  const policies = await db.select().from(userPolicies);
  const withControls = policies.filter(
    (p) => p.spendCapUsd != null || p.roamingAlertUsd != null,
  );
  if (withControls.length === 0) return { created, scanned };

  const recentPayments = await db
    .select()
    .from(payments)
    .where(and(gte(payments.createdAt, since), eq(payments.paymentMode, "live"), eq(payments.settlementStatus, "settled")))
    .limit(1000);
  scanned += recentPayments.length;
  const spendByUser = new Map<string, number>();
  for (const p of recentPayments) {
    spendByUser.set(p.userId, (spendByUser.get(p.userId) ?? 0) + Number(p.amount ?? 0));
  }

  const recentUsage = await db
    .select()
    .from(usageRecords)
    .where(gte(usageRecords.createdAt, since))
    .limit(1000);
  scanned += recentUsage.length;
  // Roaming spend estimate: roaming-tagged data records × $10/GB (the same
  // demo rate the User 360 cost card uses).
  const ROAMING_RATE_PER_GB = 10;
  const roamingSpendByUser = new Map<string, number>();
  for (const r of recentUsage) {
    if (r.recordType !== "data") continue;
    const desc = (r.description ?? "").toLowerCase();
    if (!desc.includes("roam")) continue;
    const amt = Number(r.amount ?? 0);
    const gb = (r.unit ?? "GB").toUpperCase() === "MB" ? amt / 1024 : amt;
    roamingSpendByUser.set(
      r.userId,
      (roamingSpendByUser.get(r.userId) ?? 0) + gb * ROAMING_RATE_PER_GB,
    );
  }

  const { notifyUser } = await import("./notification-targeting");

  const checks: Array<{
    ruleName: string;
    kind: "spend_cap" | "roaming_alert";
    userId: string;
    threshold: number;
    value: number;
    action: string;
  }> = [];
  for (const p of withControls) {
    const action = p.limitAction ?? "notify";
    if (p.spendCapUsd != null) {
      const threshold = Number(p.spendCapUsd);
      const value = spendByUser.get(p.userId) ?? 0;
      if (!Number.isNaN(threshold) && value >= threshold && threshold > 0) {
        checks.push({ ruleName: "User Spend Cap", kind: "spend_cap", userId: p.userId, threshold, value, action });
      }
    }
    if (p.roamingAlertUsd != null) {
      const threshold = Number(p.roamingAlertUsd);
      const value = roamingSpendByUser.get(p.userId) ?? 0;
      if (!Number.isNaN(threshold) && value >= threshold && threshold > 0) {
        checks.push({ ruleName: "User Roaming Spend Alert", kind: "roaming_alert", userId: p.userId, threshold, value, action });
      }
    }
  }

  for (const c of checks) {
    // Dedupe: one event per user+control within the window.
    const existing = await db
      .select()
      .from(riskEvents)
      .where(
        and(
          eq(riskEvents.subjectId, c.userId),
          eq(riskEvents.ruleName, c.ruleName),
          gte(riskEvents.detectedAt, since),
        ),
      )
      .limit(1);
    if (existing.length > 0) continue;

    await riskStorage.createEvent({
      category: "cost_control",
      severity: c.action === "pause" ? "high" : "medium",
      status: "open",
      title:
        c.kind === "spend_cap"
          ? `Spend cap reached: $${c.value.toFixed(2)} of $${c.threshold.toFixed(2)} (24h)`
          : `Roaming spend alert: ~$${c.value.toFixed(2)} ≥ $${c.threshold.toFixed(2)} (24h)`,
      description: `Per-user policy control "${c.ruleName}" crossed. Requested enforcement: ${c.action}.`,
      financialImpactUsd: Math.max(0, c.value - c.threshold).toFixed(2),
      subjectType: "subscriber",
      subjectId: c.userId,
      subjectLabel: `Subscriber ${c.userId}`,
      ruleName: c.ruleName,
      context: {
        policyControl: c.kind,
        threshold: c.threshold,
        value: Number(c.value.toFixed(2)),
        requestedAction: c.action,
        windowHours: 24,
      },
    });
    created++;

    try {
      await notifyUser(c.userId, {
        category: "account_billing",
        title: c.kind === "spend_cap" ? "Spend cap reached" : "Roaming spend alert",
        message:
          c.kind === "spend_cap"
            ? `Your 24h spend ($${c.value.toFixed(2)}) reached your spend cap ($${c.threshold.toFixed(2)}). Your chosen action is "${c.action}".`
            : `Your estimated roaming charges (~$${c.value.toFixed(2)}) crossed your alert threshold ($${c.threshold.toFixed(2)}).`,
        icon: "Wallet",
        metadata: { policyControl: c.kind, threshold: c.threshold, value: Number(c.value.toFixed(2)), requestedAction: c.action, redirectUrl: "/me/user360" },
      });
    } catch (err) {
      console.error("[risk] policy notification failed", err);
    }
  }

  return { created, scanned };
}

/**
 * Fire-and-forget reevaluation hook for write paths.
 * Errors are logged but do not interrupt the caller.
 */
export function triggerReevaluate(reason: string): void {
  reevaluateRisk()
    .then((r) => {
      if (r.created > 0) {
        console.log(`[risk] reevaluate (${reason}) created ${r.created} events`);
      }
    })
    .catch((err) => {
      console.error(`[risk] reevaluate (${reason}) failed`, err);
    });
}
