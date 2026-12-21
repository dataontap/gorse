// Task #548: "Network 360" subscriber-facing programmable connectivity.
//
// Server-validated, user-scoped connectivity service shared by BOTH the
// subscriber REST endpoints (routes-subscriber.ts) and the user-scoped agent
// tools (ai-tools/registry.ts, surface "me_network360"). Every function takes
// ONLY a userId that the caller derives from the authenticated session — no
// function here ever accepts a target-user argument from client input.
//
// Actions are simulated at the platform level (preferences persisted to
// users.connectivity_prefs) — no real carrier switching or in-flight
// provisioning happens (out of scope by design). The "Everywhere (in-flight &
// satellite)" coverage category is informational only and rejects actions.

import { eq, sql } from "drizzle-orm";
import { db } from "@shared/db";
import { users } from "@shared/schema";
import * as storage from "./storage";
import {
  getSubscriberNetworkInfo,
  getSubscriberConnectivityEvents,
  getSubscriberDataSessions,
  getSubscriberCallEvents,
  getSubscriberMessageEvents,
} from "./wnoc-telemetry-source";

export const EVERYWHERE_CATEGORY = "Everywhere (in-flight & satellite)";

export interface ConnectivityPrefs {
  roamingEnabled?: boolean;
  steeringPreferences?: Record<string, string>;
  updatedAt?: string;
}

function readPrefs(user: any): ConnectivityPrefs {
  const raw = user?.connectivityPrefs;
  if (raw && typeof raw === "object" && !Array.isArray(raw)) return raw as ConnectivityPrefs;
  return {};
}

async function savePrefs(userId: string, prefs: ConnectivityPrefs): Promise<void> {
  await db
    .update(users)
    .set({ connectivityPrefs: { ...prefs, updatedAt: new Date().toISOString() } })
    .where(eq(users.id, userId));
}

async function getPrimaryPlan(userId: string) {
  const subs = await storage.getUserSubscriptionsWithPlans(userId);
  const primary = subs.find((s: any) => s.status === "active") || subs[0] || null;
  const plan = primary?.planId ? await storage.getPlan(primary.planId) : undefined;
  if (plan) {
    // neon-http misparses boolean column VALUES (every drizzle-read boolean
    // comes back false even when the row stores true). Recover the two flags
    // this module gates on via the codebase-standard per-query ::int cast.
    try {
      const r: any = await db.execute(
        sql`SELECT (enable_roaming)::int AS er, (enable_satellite)::int AS es FROM plans WHERE id = ${plan.id}`,
      );
      const rows: any[] = Array.isArray(r) ? r : (r?.rows ?? []);
      if (rows[0]) {
        (plan as any).enableRoaming = Number(rows[0].er) === 1;
        (plan as any).enableSatellite = Number(rows[0].es) === 1;
      }
    } catch {
      // Leave the drizzle-read values in place; worst case the flags read false.
    }
  }
  return { subscription: primary, plan };
}

function planCountries(plan: any): string[] {
  return Array.isArray(plan?.country) ? plan.country.filter((c: any) => typeof c === "string") : [];
}

function steeringConfig(plan: any): Record<string, any> {
  const cfg = plan?.networkSteeringConfig;
  return cfg && typeof cfg === "object" && !Array.isArray(cfg) ? cfg : {};
}

function roamingSupported(plan: any): boolean {
  return !!plan?.roamingType && plan.roamingType !== "None";
}

function roamingCountriesOf(plan: any): string[] {
  return Array.isArray(plan?.roamingCountries)
    ? plan.roamingCountries.filter((c: any) => typeof c === "string")
    : [];
}

// ---------------------------------------------------------------------------
// Live carrier status (from WNOC network alerts) — best-effort matching of
// active alerts to a country and/or carrier name. Read-only, no PII.
// ---------------------------------------------------------------------------
async function getActiveAlertRows(): Promise<any[]> {
  try {
    const alerts = await storage.getNetworkAlerts({ status: "active", limit: 200 });
    return Array.isArray(alerts) ? alerts : [];
  } catch {
    return [];
  }
}

function alertMatches(alert: any, needle: string): boolean {
  const n = needle.toLowerCase();
  const hay = `${alert?.region ?? ""} ${alert?.title ?? ""} ${alert?.description ?? ""}`.toLowerCase();
  return hay.includes(n);
}

function carrierLiveStatus(alerts: any[], carrier: string, country: string) {
  const relevant = alerts.filter(
    (a) => alertMatches(a, carrier) || alertMatches(a, country),
  );
  const worst = relevant.some((a) => a.severity === "critical")
    ? "outage_risk"
    : relevant.some((a) => a.severity === "high" || a.severity === "warning")
      ? "degraded"
      : "normal";
  return {
    status: worst,
    activeAlerts: relevant.length,
  };
}

// ---------------------------------------------------------------------------
// Connectivity state (roaming + steering + coverage)
// ---------------------------------------------------------------------------
export async function getMyConnectivityState(userId: string) {
  const [{ subscription, plan }, user] = await Promise.all([
    getPrimaryPlan(userId),
    storage.getUser(userId),
  ]);
  if (!subscription || !plan) {
    return { hasSubscription: false as const };
  }
  const prefs = readPrefs(user);
  const supported = roamingSupported(plan);
  const roamingEnabled = supported
    ? (prefs.roamingEnabled ?? plan.enableRoaming ?? true)
    : false;
  const cfg = steeringConfig(plan);
  const homeCountries = planCountries(plan);
  const multiCountry = homeCountries.length > 1 || Object.keys(cfg).length > 1;

  const steering = Object.entries(cfg).map(([country, c]: [string, any]) => {
    const carriers = Object.entries(c?.carrierPriorities || {}).map(
      ([name, priority]) => ({ name, priority: String(priority) }),
    );
    return {
      country,
      enabled: !!c?.enabled,
      steeringMode: c?.steeringMode ?? "automated",
      userSteeringAllowed: !!c?.enabled && c?.steeringMode === "userSteering",
      carriers,
      preferredCarrier: prefs.steeringPreferences?.[country] ?? null,
    };
  });

  return {
    hasSubscription: true as const,
    subscription: {
      id: subscription.id,
      status: subscription.status,
      planName: (subscription as any).planName ?? plan.name ?? null,
    },
    multiCountry,
    homeCountries,
    roaming: {
      supported,
      type: plan.roamingType ?? null,
      coverage: plan.roamingCoverage ?? null,
      countries: roamingCountriesOf(plan),
      enabled: roamingEnabled,
      source: supported && prefs.roamingEnabled !== undefined ? "user_preference" : "plan_default",
    },
    steering,
    coverageCategories: [
      ...homeCountries.map((c) => ({ category: c, kind: "home" as const, actionable: true })),
      ...(supported
        ? plan.roamingCoverage === "allCountries"
          ? [{ category: "All countries (roaming)", kind: "roaming" as const, actionable: true }]
          : roamingCountriesOf(plan).map((c) => ({ category: c, kind: "roaming" as const, actionable: true }))
        : []),
      ...(plan.enableSatellite
        ? [{ category: EVERYWHERE_CATEGORY, kind: "everywhere" as const, actionable: false }]
        : []),
    ],
  };
}

// ---------------------------------------------------------------------------
// Actions — server-validated; shared by agent tools and UI controls.
// ---------------------------------------------------------------------------
export async function setMyRoaming(userId: string, enabled: boolean) {
  const [{ plan }, user] = await Promise.all([getPrimaryPlan(userId), storage.getUser(userId)]);
  if (!plan) throw new Error("No active subscription plan found");
  if (!roamingSupported(plan)) {
    throw new Error(
      `Your plan does not include roaming (roaming type: ${plan.roamingType ?? "not set"}), so roaming cannot be turned ${enabled ? "on" : "off"}.`,
    );
  }
  const prefs = readPrefs(user);
  await savePrefs(userId, { ...prefs, roamingEnabled: enabled });
  return { roamingEnabled: enabled, roamingType: plan.roamingType ?? null };
}

export async function setMySteeringPreference(userId: string, country: string, carrier: string) {
  const [{ plan }, user] = await Promise.all([getPrimaryPlan(userId), storage.getUser(userId)]);
  if (!plan) throw new Error("No active subscription plan found");
  if (country === EVERYWHERE_CATEGORY) {
    throw new Error(
      `"${EVERYWHERE_CATEGORY}" is an informational coverage category — network preferences cannot be set for in-flight/satellite coverage.`,
    );
  }
  const cfg = steeringConfig(plan);
  const homeCountries = planCountries(plan);
  const multiCountry = homeCountries.length > 1 || Object.keys(cfg).length > 1;
  if (!multiCountry) {
    throw new Error("Network preference is only available on multi-country plans.");
  }
  const countryCfg = cfg[country];
  if (!countryCfg || !countryCfg.enabled) {
    throw new Error(`Network steering is not configured for ${country} on your plan.`);
  }
  if (countryCfg.steeringMode !== "userSteering") {
    throw new Error(
      `Your plan manages the network in ${country} automatically (${countryCfg.steeringMode}) — a personal preference cannot override it.`,
    );
  }
  const carriers = Object.keys(countryCfg.carrierPriorities || {});
  if (!carriers.includes(carrier)) {
    throw new Error(
      `"${carrier}" is not an available network in ${country}. Available: ${carriers.join(", ") || "none"}.`,
    );
  }
  const prefs = readPrefs(user);
  await savePrefs(userId, {
    ...prefs,
    steeringPreferences: { ...(prefs.steeringPreferences || {}), [country]: carrier },
  });
  return { country, preferredCarrier: carrier, availableCarriers: carriers };
}

export async function checkTripReadiness(userId: string, destinationCountry: string) {
  const state = await getMyConnectivityState(userId);
  if (!state.hasSubscription) {
    return { ready: false, destinationCountry, checks: [
      { key: "subscription", ok: false, detail: "No active subscription." },
    ] };
  }
  const dest = destinationCountry.trim();
  const isHome = state.homeCountries.some((c) => c.toLowerCase() === dest.toLowerCase());
  const roamingCovered =
    isHome ||
    (state.roaming.supported &&
      (state.roaming.coverage === "allCountries" ||
        state.roaming.countries.some((c) => c.toLowerCase() === dest.toLowerCase())));
  const steeringEntry = state.steering.find(
    (s) => s.country.toLowerCase() === dest.toLowerCase(),
  );
  const alerts = await getActiveAlertRows();
  const destAlerts = alerts.filter((a) => alertMatches(a, dest));
  const hasEverywhere = state.coverageCategories.some((c) => c.kind === "everywhere");

  const checks = [
    { key: "subscription", ok: true, detail: `Active plan: ${state.subscription.planName ?? "unknown"}.` },
    isHome
      ? { key: "coverage", ok: true, detail: `${dest} is a home country on your plan.` }
      : {
          key: "coverage",
          ok: !!roamingCovered,
          detail: roamingCovered
            ? `${dest} is covered by your plan's roaming (${state.roaming.type}).`
            : `${dest} is not in your plan's roaming coverage.`,
        },
    ...(!isHome && state.roaming.supported
      ? [{
          key: "roaming_enabled",
          ok: state.roaming.enabled,
          detail: state.roaming.enabled
            ? "Roaming is turned on."
            : "Roaming is currently turned off — turn it on before your trip.",
        }]
      : []),
    ...(steeringEntry
      ? [{
          key: "network_preference",
          ok: true,
          detail: steeringEntry.preferredCarrier
            ? `Preferred network in ${dest}: ${steeringEntry.preferredCarrier}.`
            : `Networks in ${dest}: ${steeringEntry.carriers.map((c) => c.name).join(", ") || "managed automatically"}${steeringEntry.userSteeringAllowed ? " (you may set a preference)" : ""}.`,
        }]
      : []),
    {
      key: "network_alerts",
      ok: destAlerts.length === 0,
      detail:
        destAlerts.length === 0
          ? `No active network alerts affecting ${dest}.`
          : `${destAlerts.length} active network alert(s) may affect ${dest}: ${destAlerts.slice(0, 3).map((a) => a.title).join("; ")}.`,
    },
    ...(hasEverywhere
      ? [{
          key: "everywhere",
          ok: true,
          detail: `${EVERYWHERE_CATEGORY} coverage is included on your plan (informational — satellite/in-flight availability depends on the aircraft/provider).`,
        }]
      : []),
  ];
  const ready = checks.every((c) => c.ok);
  return { ready, destinationCountry: dest, checks };
}

// ---------------------------------------------------------------------------
// Per-country multi-carrier view (steering config × live WNOC carrier status)
// ---------------------------------------------------------------------------
export async function getMyCarrierMatrix(userId: string) {
  const state = await getMyConnectivityState(userId);
  if (!state.hasSubscription) return { hasSubscription: false as const, countries: [] };
  const alerts = await getActiveAlertRows();
  const countries = state.steering.map((s) => ({
    country: s.country,
    enabled: s.enabled,
    steeringMode: s.steeringMode,
    userSteeringAllowed: s.userSteeringAllowed,
    preferredCarrier: s.preferredCarrier,
    carriers: s.carriers.map((c) => ({
      ...c,
      preferred: s.preferredCarrier === c.name,
      live: carrierLiveStatus(alerts, c.name, s.country),
    })),
  }));
  const everywhere = state.coverageCategories.find((c) => c.kind === "everywhere")
    ? {
        category: EVERYWHERE_CATEGORY,
        informationalOnly: true,
        note: "Satellite / in-flight coverage rides partner constellations and airline Wi-Fi agreements. Availability is shown for awareness only — no preferences or switching apply here.",
      }
    : null;
  return { hasSubscription: true as const, countries, everywhere };
}

// ---------------------------------------------------------------------------
// My alerts — active network alerts relevant to the user's plan footprint.
// ---------------------------------------------------------------------------
export async function getMyAlerts(userId: string) {
  const state = await getMyConnectivityState(userId);
  if (!state.hasSubscription) return { hasSubscription: false as const, alerts: [] };
  const footprint = [
    ...state.homeCountries,
    ...(state.roaming.coverage === "allCountries" ? [] : state.roaming.countries),
  ];
  const alerts = await getActiveAlertRows();
  const relevant = (
    state.roaming.coverage === "allCountries"
      ? alerts
      : alerts.filter((a) => footprint.some((c) => alertMatches(a, c)))
  ).slice(0, 20);
  return {
    hasSubscription: true as const,
    footprint,
    alerts: relevant.map((a) => ({
      title: a.title,
      severity: a.severity,
      type: a.type,
      region: a.region ?? null,
      lastSeenAt: a.lastSeenAt ?? null,
    })),
  };
}

// ---------------------------------------------------------------------------
// My usage — plan allowances × deterministic user-slice telemetry.
// ---------------------------------------------------------------------------
export async function getMyUsageSummary(userId: string) {
  const { subscription, plan } = await getPrimaryPlan(userId);
  if (!subscription || !plan) return { hasSubscription: false as const };
  const [sessions, calls, messages] = await Promise.all([
    getSubscriberDataSessions(userId),
    getSubscriberCallEvents(userId),
    getSubscriberMessageEvents(userId),
  ]);
  const dataUsedMB = Math.round(sessions.reduce((sum, s) => sum + (s.dataUsedMB || 0), 0));
  const voiceMinutesUsed = Math.round(
    calls.reduce((sum, c) => sum + (c.durationSeconds || 0), 0) / 60,
  );
  return {
    hasSubscription: true as const,
    planName: (subscription as any).planName ?? plan.name ?? null,
    data: {
      usedMB: dataUsedMB,
      allowanceGB: plan.generalDataAmount ?? null,
      unlimited: plan.generalDataAmount == null,
    },
    voice: {
      minutesUsed: voiceMinutesUsed,
      allowanceMinutes: plan.voiceMinutes ?? null,
      unlimited: plan.voiceType === "Unlimited",
    },
    sms: {
      sent: messages.length,
      allowance: plan.smsCount ?? null,
      unlimited: plan.smsType === "Unlimited",
    },
  };
}

// ---------------------------------------------------------------------------
// D2C observability — the user's OWN sessions / attach events / quality.
// Deterministic simulator slice keyed by userId (same source the staff WNOC
// drill-down uses), so the staff and subscriber views line up.
// ---------------------------------------------------------------------------
export async function getMyObservability(userId: string) {
  const [info, events, sessions] = await Promise.all([
    getSubscriberNetworkInfo(userId),
    getSubscriberConnectivityEvents(userId),
    getSubscriberDataSessions(userId),
  ]);
  const quality = {
    signalStrengthDbm: info.signalStrength,
    signalQuality:
      info.signalStrength > -75 ? "excellent" : info.signalStrength > -90 ? "good" : "fair",
    networkType: info.networkType,
    currentNetwork: info.currentNetwork,
    roaming: info.roaming,
    connectionStatus: info.connectionStatus,
    lastConnected: info.lastConnected,
    country: info.location.country,
    city: info.location.city,
  };
  return {
    quality,
    // Whitelist fields only: cellId / sector location are CPNI-class line
    // identifiers (threat model I3) and the staff User 360 card discloses
    // "no CPNI identifiers" — keep the payload true to that promise.
    attachEvents: events.map((e: any) => ({
      id: e.id,
      timestamp: e.timestamp,
      eventType: e.eventType,
      description: e.description,
      networkType: e.networkType,
    })),
    dataSessions: sessions.map((s) => ({
      id: s.id,
      startTime: s.startTime,
      endTime: s.endTime ?? null,
      status: s.status,
      apn: s.apn,
      ratType: s.ratType,
      dataUsedMB: s.dataUsedMB,
      uplinkMB: s.uplinkMB,
      downlinkMB: s.downlinkMB,
    })),
  };
}
