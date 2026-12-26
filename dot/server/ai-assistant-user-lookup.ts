// AI Assistant — Role-gated `find_user` capability with two-stage CPNI flow.
//
// Stage 1 (masked) returns a minimal, masked acknowledgement of who matched.
//   No deep links, no IDs, no IP/city/ICCID/lineId etc.
// Stage 2 (full) returns role-tiered details *and* the in-app deep link, but
//   only after the caller has acknowledged CPNI in this session for the
//   specific target user. The ack map is stored on the Express session, so
//   the key (targetUserId) is implicitly per-session (i.e., per-actor) and
//   per-target. TTL matches `routes-agent-crm.ts` ACK_TTL_MS so both CRM
//   and assistant flows stay in sync.
//
// Refused for `user` and `partner` roles. Honour `getEffectiveRole()` so the
// session-scoped view-as-role downgrade clamps the response.

import type { Request } from "express";
import { storage, getUserGroup } from "./storage";
import { db } from "@shared/db";
import { paymentMethods, userActivityLogs } from "@shared/schema";
import { eq, and, gte, count, sql } from "drizzle-orm";
import type { User } from "@shared/schema";

export type AssistantRole = "user" | "tester" | "admin" | "owner" | "agent" | "partner";

// ---------------------------------------------------------------------------
// Public response shapes
// ---------------------------------------------------------------------------

export interface AssistantUserMatchMasked {
  id: string;                  // server-issued UUID — needed by Reveal CTA
  emailMasked: string;
  nameMasked: string;
  role: string | null;
  lineStatusMasked: string | null;
}

export interface AssistantUserMatchFull {
  id: string;
  email: string;
  name: string | null;
  role: string | null;
  lineStatus: string | null;
  lastSeenAt: string | null;
  organizationId: string | null;
  groupName?: string | null;
  subscriptionCount?: number;
  recentActivityCount?: number; // last 7 days
  // Admin-and-above fields
  phone?: string | null;
  cityRegion?: string | null;
  oxioSyncStatus?: string | null;
  iccid?: string | null;
  lineId?: string | null;
  endUserId?: string | null;
  paymentMethodCount?: number;
  enabled?: boolean;
  // Owner-only fields
  oxioLastError?: string | null;
  lastIp?: string | null;
  ownsOrganizationCount?: number;
  // Always present at Stage 2
  deepLinkPath: string;
}

export interface AssistantUserLookup {
  revealLevel: "masked" | "full" | "refused";
  query: string;
  matches: AssistantUserMatchMasked[] | AssistantUserMatchFull[];
  // Top-3 fuzzy fallbacks when `matches` is empty. Always masked.
  closestMatches?: AssistantUserMatchMasked[];
  totalMatches: number;
  needsCpniAck: boolean;
  refusalReason?: string;
}

// Keep in lock-step with routes-agent-crm.ts ACK_TTL_MS (30 minutes). If the
// canonical CPNI window changes, update both call sites or extract to a
// shared config module.
const ACK_TTL_MS = 30 * 60 * 1000;
const MAX_MATCHES = 5;
const CLOSEST_MATCHES = 3;

// ---------------------------------------------------------------------------
// Masking helpers
// ---------------------------------------------------------------------------

// Mask both the local-part and the domain so neither leaks the host.
//   "aakstinas@oxio.io" -> "a*******s@o***.io"
//   "j@x.io"            -> "j@•••.io"
export function maskEmail(email: string | null | undefined): string {
  if (!email) return "•••";
  const [localRaw, domainRaw] = email.split("@");
  if (!localRaw || !domainRaw) return "•••";
  const local = localRaw.length <= 2
    ? `${localRaw[0] ?? "•"}*`
    : `${localRaw[0]}${"*".repeat(Math.max(localRaw.length - 2, 1))}${localRaw[localRaw.length - 1]}`;
  const dotIdx = domainRaw.lastIndexOf(".");
  const tld = dotIdx >= 0 ? domainRaw.slice(dotIdx) : "";
  const host = dotIdx >= 0 ? domainRaw.slice(0, dotIdx) : domainRaw;
  const maskedHost = host.length <= 1
    ? `${host[0] ?? "•"}***`
    : `${host[0]}${"*".repeat(Math.max(host.length - 1, 2))}`;
  return `${local}@${maskedHost}${tld}`;
}

// Mask phone retaining only the final two digits (per task spec example
// `+1 ••• ••• ••42`).
export function maskPhone(phone: string | null | undefined): string | null {
  if (!phone) return null;
  const digits = phone.replace(/\D/g, "");
  if (digits.length < 2) return "+• ••• ••• ••••";
  const cc = digits.length > 10 ? `+${digits.slice(0, digits.length - 10)} ` : "+• ";
  return `${cc}••• ••• ••${digits.slice(-2)}`;
}

// Mask name to first-initial + asterisks: "Aksel Akstinas" -> "A**** A*******".
export function maskName(
  first: string | null | undefined,
  last: string | null | undefined,
  fallback: string | null | undefined,
): string {
  const maskWord = (w: string): string => {
    const t = w.trim();
    if (!t) return "";
    if (t.length === 1) return `${t[0]}*`;
    return `${t[0]}${"*".repeat(Math.max(t.length - 1, 3))}`;
  };
  const f = (first || "").trim();
  const l = (last || "").trim();
  if (f || l) {
    return [maskWord(f), maskWord(l)].filter(Boolean).join(" ") || "•••";
  }
  const fb = (fallback || "").trim();
  if (!fb) return "•••";
  return fb.split(/\s+/).map(maskWord).join(" ");
}

// Mask line status — keep only the first letter so the model can't claim a
// definite state in Stage 1.
function maskLineStatus(status: string | null | undefined): string | null {
  if (!status) return null;
  const s = status.trim();
  if (!s) return null;
  return `${s[0].toUpperCase()}***`;
}

// ---------------------------------------------------------------------------
// CPNI ack — session-scoped per (actor, targetUserId)
// ---------------------------------------------------------------------------

interface SessionAckMap {
  [targetUserId: string]: number; // expiry (ms since epoch)
}

interface AssistantSession {
  assistantCpniAck?: SessionAckMap;
}

function readAckMap(req: Request): SessionAckMap {
  const session = req.session as unknown as AssistantSession | undefined;
  if (!session) return {};
  if (!session.assistantCpniAck) session.assistantCpniAck = {};
  return session.assistantCpniAck;
}

export function isAssistantCpniAckValid(req: Request, targetUserId: string): boolean {
  const map = readAckMap(req);
  const exp = map[targetUserId];
  if (!exp) return false;
  if (exp < Date.now()) {
    delete map[targetUserId];
    return false;
  }
  return true;
}

export function setAssistantCpniAck(req: Request, targetUserId: string): number {
  const map = readAckMap(req);
  const expiresAt = Date.now() + ACK_TTL_MS;
  map[targetUserId] = expiresAt;
  return expiresAt;
}

export function clearAssistantCpniAck(req: Request, targetUserId?: string): void {
  const session = req.session as unknown as AssistantSession | undefined;
  if (!session) return;
  if (!targetUserId) {
    delete session.assistantCpniAck;
    return;
  }
  if (session.assistantCpniAck) delete session.assistantCpniAck[targetUserId];
}

// ---------------------------------------------------------------------------
// Search & similarity
// ---------------------------------------------------------------------------

function deepLinkFor(role: AssistantRole, userId: string, _email: string | null): string {
  if (role === "agent") {
    return `/agent/crm?userId=${encodeURIComponent(userId)}`;
  }
  // admin / owner — User Management detail
  return `https://gorse.dotmobile.app/admin/users/${userId}`;
}

async function fetchEnrichment(userId: string, role: AssistantRole): Promise<{
  groupName: string | null;
  subscriptionCount: number;
  recentActivityCount: number;
  paymentMethodCount: number;
  ownsOrganizationCount: number;
}> {
  const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
  const [grp, subs, acts, pms, orgs] = await Promise.all([
    getUserGroup(userId).catch(() => undefined),
    storage.getUserSubscriptions(userId).catch(() => [] as unknown[]),
    db.select({ c: count() }).from(userActivityLogs)
      .where(and(eq(userActivityLogs.userId, userId), gte(userActivityLogs.createdAt, sevenDaysAgo)))
      .catch(() => [{ c: 0 }] as Array<{ c: number }>),
    role === "agent"
      ? Promise.resolve([{ c: 0 }] as Array<{ c: number }>)
      : db.select({ c: count() }).from(paymentMethods).where(eq(paymentMethods.userId, userId))
          .catch(() => [{ c: 0 }] as Array<{ c: number }>),
    role === "owner"
      ? db.execute(sql`SELECT COUNT(*)::int AS c FROM organizations WHERE owner_id = ${userId}`)
          .then((r) => {
            const rows = (r as unknown as { rows?: Array<{ c: number }> }).rows;
            return rows && rows[0] ? rows[0].c : 0;
          })
          .catch(() => 0)
      : Promise.resolve(0),
  ]);
  return {
    groupName: grp?.name ?? null,
    subscriptionCount: Array.isArray(subs) ? subs.length : 0,
    recentActivityCount: Number(acts[0]?.c ?? 0),
    paymentMethodCount: Number((pms as Array<{ c: number }>)[0]?.c ?? 0),
    ownsOrganizationCount: typeof orgs === "number" ? orgs : 0,
  };
}

// Cheap token-based score: 1.0 for exact email/name match, partial credit for
// substring or shared tokens. Only used to rank closest matches when the
// strict search returns nothing.
function similarity(query: string, u: User): number {
  const q = query.trim().toLowerCase();
  if (!q) return 0;
  const email = (u.email || "").toLowerCase();
  const first = (u.firstName || "").toLowerCase();
  const last = (u.lastName || "").toLowerCase();
  const name = (u.name || "").toLowerCase();
  const full = `${first} ${last}`.trim();
  if (email === q) return 1;
  if (full && full === q) return 0.95;
  if (email.startsWith(q)) return 0.9;
  if (full.startsWith(q) || name.startsWith(q)) return 0.85;
  if (email.includes(q)) return 0.7;
  if (full.includes(q) || name.includes(q)) return 0.6;
  // Token overlap
  const qTokens = q.split(/[\s@.]+/).filter(Boolean);
  const uTokens = `${email} ${full} ${name}`.split(/[\s@.]+/).filter(Boolean);
  let hits = 0;
  for (const t of qTokens) {
    if (t.length < 2) continue;
    if (uTokens.some((x) => x.includes(t) || t.includes(x))) hits += 1;
  }
  if (hits === 0) return 0;
  return Math.min(0.5, hits / qTokens.length * 0.5);
}

async function searchUsers(query: string): Promise<{ exact: User[]; closest: User[] }> {
  const all = await storage.getAllUsers();
  const q = query.trim().toLowerCase();
  if (!q) return { exact: [], closest: [] };
  // A pasted user ID matches that account only, never digits in a phone number.
  if (/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(q)) {
    return { exact: all.filter((u: User) => u.id.toLowerCase() === q), closest: [] };
  }
  const phoneDigits = q.replace(/\D/g, "");
  // Task #655: env-gate phone matching so an archived/stale-env number can no
  // longer be used to find (or be attributed to) a user.
  const { getEnvSafeUserLineFieldsMap } = await import("./oxio-line-fields");
  const safeMap = phoneDigits.length >= 4 ? await getEnvSafeUserLineFieldsMap(all) : new Map();
  const exact = all.filter((u: User) => {
    const email = (u.email || "").toLowerCase();
    const first = (u.firstName || "").toLowerCase();
    const last = (u.lastName || "").toLowerCase();
    const name = (u.name || "").toLowerCase();
    const full = `${first} ${last}`.trim();
    if (email.includes(q)) return true;
    if (full && full.includes(q)) return true;
    if (name.includes(q)) return true;
    if (phoneDigits.length >= 4) {
      const safePhone = (u.oxioLineId && safeMap.get(u.oxioLineId)?.phoneNumber) || "";
      const userPhone = safePhone.replace(/\D/g, "");
      if (userPhone.includes(phoneDigits)) return true;
    }
    return false;
  });
  if (exact.length > 0) {
    return { exact: exact.slice(0, MAX_MATCHES), closest: [] };
  }
  const scored = all
    .map((u) => ({ u, s: similarity(q, u) }))
    .filter((row) => row.s > 0)
    .sort((a, b) => b.s - a.s)
    .slice(0, CLOSEST_MATCHES)
    .map((row) => row.u);
  return { exact: [], closest: scored };
}

// ---------------------------------------------------------------------------
// Mappers
// ---------------------------------------------------------------------------

function toMasked(u: User, safeStatus?: string | null): AssistantUserMatchMasked {
  return {
    id: u.id,
    emailMasked: maskEmail(u.email),
    nameMasked: maskName(u.firstName, u.lastName, u.name),
    role: u.role ?? null,
    lineStatusMasked: maskLineStatus(safeStatus ?? null),
  };
}

// Env-gated masked mapper (Task #655): line status only from a current-env,
// non-archived line. One query for the whole (small) match list.
async function toMaskedList(usersIn: User[]): Promise<AssistantUserMatchMasked[]> {
  const { getEnvSafeUserLineFieldsMap } = await import("./oxio-line-fields");
  const safeMap = await getEnvSafeUserLineFieldsMap(usersIn);
  return usersIn.map((u) =>
    toMasked(u, u.oxioLineId ? safeMap.get(u.oxioLineId)?.status ?? null : null),
  );
}

function joinName(u: User): string | null {
  if (u.name && u.name.trim()) return u.name.trim();
  const composed = `${u.firstName ?? ""} ${u.lastName ?? ""}`.trim();
  return composed || null;
}

async function toFull(u: User, role: AssistantRole): Promise<AssistantUserMatchFull> {
  const enr = await fetchEnrichment(u.id, role);
  // Task #655: env-gate the denormalized line fields — archived/stale-env
  // credentials never surface in assistant results.
  const { getEnvSafeUserLineFields } = await import("./oxio-line-fields");
  const safeLine = await getEnvSafeUserLineFields(u);
  // Agent tier — name, email, role, status, last login, brand/org, group, sub/activity counts
  const base: AssistantUserMatchFull = {
    id: u.id,
    email: u.email,
    name: joinName(u),
    role: u.role ?? null,
    lineStatus: safeLine.status,
    lastSeenAt: u.lastSeenAt ? new Date(u.lastSeenAt).toISOString() : null,
    organizationId: u.organizationId ?? null,
    groupName: enr.groupName,
    subscriptionCount: enr.subscriptionCount,
    recentActivityCount: enr.recentActivityCount,
    deepLinkPath: deepLinkFor(role, u.id, u.email ?? null),
  };
  if (role === "admin" || role === "owner") {
    base.phone = safeLine.phoneNumber;
    base.cityRegion = [u.lastCity, u.lastCountry].filter(Boolean).join(", ") || null;
    base.oxioSyncStatus = u.oxioSyncStatus ?? null;
    base.iccid = safeLine.iccid;
    base.lineId = safeLine.lineId;
    base.endUserId = u.oxioEndUserId ?? null;
    base.paymentMethodCount = enr.paymentMethodCount;
    base.enabled = u.enabled ?? null;
  }
  if (role === "owner") {
    base.oxioLastError = u.oxioLastError ?? null;
    base.lastIp = u.lastIp ?? null;
    base.ownsOrganizationCount = enr.ownsOrganizationCount;
  }
  return base;
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

function refusal(query: string): AssistantUserLookup {
  return {
    revealLevel: "refused",
    query,
    matches: [],
    totalMatches: 0,
    needsCpniAck: false,
    refusalReason:
      "Looking up other users is not available with your role. Please contact support if you need help with your account.",
  };
}

export async function lookupUserMasked(
  query: string,
  role: AssistantRole,
): Promise<AssistantUserLookup> {
  if (role === "user" || role === "tester" || role === "partner") return refusal(query);
  const { exact, closest } = await searchUsers(query);
  return {
    revealLevel: "masked",
    query,
    matches: await toMaskedList(exact),
    closestMatches:
      exact.length === 0 && closest.length > 0 ? await toMaskedList(closest) : undefined,
    totalMatches: exact.length,
    needsCpniAck: exact.length > 0,
  };
}

// `lookupUserFull` is the helper invoked by the action handler. It returns
// the full view *only* for targets the caller has CPNI-acknowledged in this
// session; otherwise it falls back to the masked view automatically so the
// UI can prompt for the ack.
export async function lookupUserFull(
  req: Request,
  query: string,
  role: AssistantRole,
  targetUserId?: string,
): Promise<AssistantUserLookup> {
  if (role === "user" || role === "tester" || role === "partner") return refusal(query);
  let exact: User[] = [];
  let closest: User[] = [];
  if (targetUserId) {
    const u = await storage.getUser(targetUserId);
    if (u) exact = [u];
  } else {
    const result = await searchUsers(query);
    exact = result.exact;
    closest = result.closest;
  }
  // Closest matches that have been individually CPNI-acked are also revealable
  // (this is what enables the no-exact-match Reveal button to progress to Stage 2).
  const candidates: User[] = [...exact, ...closest];
  const revealable = candidates.filter((u) => isAssistantCpniAckValid(req, u.id));
  if (revealable.length === 0) {
    return {
      revealLevel: "masked",
      query,
      matches: await toMaskedList(exact),
      closestMatches:
        exact.length === 0 && closest.length > 0 ? await toMaskedList(closest) : undefined,
      totalMatches: exact.length,
      needsCpniAck: exact.length > 0 || closest.length > 0,
    };
  }
  const fullMatches = await Promise.all(revealable.map((u) => toFull(u, role)));
  return {
    revealLevel: "full",
    query,
    matches: fullMatches,
    totalMatches: fullMatches.length,
    needsCpniAck: false,
  };
}
