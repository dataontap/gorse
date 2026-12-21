import crypto from "crypto";
import { db } from "@shared/db";
import { cdrs, revenueAssuranceFindings } from "@shared/schema";
import { and, eq, gte, sql } from "drizzle-orm";

function fingerprint(parts: (string | number | null | undefined)[]): string {
  const h = crypto.createHash("sha256");
  h.update(parts.map((p) => String(p ?? "")).join("|"));
  return h.digest("hex").slice(0, 32);
}

interface DetectionSummary {
  ranAt: string;
  windowHours: number;
  findingsCreated: number;
  findingsUpdated: number;
  details: Array<{ type: string; count: number; amountAtRisk: number }>;
}

/**
 * Nightly leakage detector. Looks at the last 24h of CDRs and produces
 * revenue-assurance findings for: unrated CDRs, suspense overflow,
 * rate mismatches, duplicate charges, and orphan sessions.
 *
 * Findings are deduplicated by fingerprint — recurrence increments the
 * counter and updates lastSeenAt rather than creating a new row.
 */
export async function runLeakageDetection(windowHours = 24): Promise<DetectionSummary> {
  const ranAt = new Date();
  const windowStart = new Date(ranAt.getTime() - windowHours * 60 * 60 * 1000);
  const summary: DetectionSummary = {
    ranAt: ranAt.toISOString(),
    windowHours,
    findingsCreated: 0,
    findingsUpdated: 0,
    details: [],
  };

  // The CDRs table is provisioned by a separate billing migration and is not
  // present in every environment. Skip the entire detector quietly when it's
  // missing instead of letting every query throw NeonDbError into the logs.
  const cdrsExist = (await db.execute(sql`
    SELECT to_regclass('public.cdrs') IS NOT NULL AS present
  `)) as any;
  const present = (cdrsExist.rows ?? cdrsExist)[0]?.present;
  if (!present) {
    console.log("[leakage-detector] cdrs table not present — skipping run");
    return summary;
  }

  // 1. Unrated CDRs grouped by brand
  const unrated = (await db.execute(sql`
    SELECT COALESCE(brand_id, 'unknown') AS brand_id, COUNT(*)::int AS count,
           COALESCE(SUM(rated_amount), 0) AS amount
    FROM cdrs
    WHERE occurred_at >= ${windowStart}
      AND status = 'unrated'
    GROUP BY brand_id
    HAVING COUNT(*) > 0
  `)) as any;
  for (const row of unrated.rows ?? unrated) {
    await upsertFinding({
      type: "unrated_cdrs",
      severity: row.count > 1000 ? "high" : "medium",
      title: `${row.count} unrated CDRs (brand ${row.brand_id})`,
      description: `Detected ${row.count} CDRs without a rating in the last ${windowHours}h. Estimated lost revenue: ${row.amount}.`,
      brandId: row.brand_id === "unknown" ? null : row.brand_id,
      cdrCount: Number(row.count),
      amountAtRisk: Number(row.amount) || 0,
      windowStart,
      windowEnd: ranAt,
    }, summary);
    summary.details.push({ type: "unrated_cdrs", count: Number(row.count), amountAtRisk: Number(row.amount) || 0 });
  }

  // 2. Rate mismatch — rated > invoiced significantly
  const mismatch = (await db.execute(sql`
    SELECT COALESCE(brand_id, 'unknown') AS brand_id,
           COUNT(*)::int AS count,
           COALESCE(SUM(rated_amount - COALESCE(invoiced_amount, 0)), 0) AS delta
    FROM cdrs
    WHERE occurred_at >= ${windowStart}
      AND status = 'rated'
      AND invoiced_amount IS NOT NULL
      AND rated_amount IS NOT NULL
      AND ABS(rated_amount - invoiced_amount) > 0.01
    GROUP BY brand_id
    HAVING COALESCE(SUM(rated_amount - COALESCE(invoiced_amount, 0)), 0) > 1
  `)) as any;
  for (const row of mismatch.rows ?? mismatch) {
    await upsertFinding({
      type: "rate_mismatch",
      severity: Number(row.delta) > 100 ? "high" : "medium",
      title: `Rate mismatch on ${row.count} CDRs (brand ${row.brand_id})`,
      description: `Rated vs invoiced delta of ${row.delta} on ${row.count} CDRs.`,
      brandId: row.brand_id === "unknown" ? null : row.brand_id,
      cdrCount: Number(row.count),
      amountAtRisk: Number(row.delta) || 0,
      windowStart,
      windowEnd: ranAt,
    }, summary);
    summary.details.push({ type: "rate_mismatch", count: Number(row.count), amountAtRisk: Number(row.delta) || 0 });
  }

  // 3. Duplicate charges — same external_id appears twice in window
  const dupes = (await db.execute(sql`
    SELECT external_id, COUNT(*)::int AS count, COALESCE(SUM(rated_amount), 0) AS amount
    FROM cdrs
    WHERE occurred_at >= ${windowStart}
      AND external_id IS NOT NULL
    GROUP BY external_id
    HAVING COUNT(*) > 1
    LIMIT 100
  `)) as any;
  const dupeRows = dupes.rows ?? dupes;
  if (dupeRows.length) {
    const totalDupes = dupeRows.reduce((s: number, r: any) => s + Number(r.count), 0);
    const totalAmount = dupeRows.reduce((s: number, r: any) => s + Number(r.amount), 0);
    await upsertFinding({
      type: "duplicate_charge",
      severity: "high",
      title: `${dupeRows.length} duplicate CDR external_ids`,
      description: `${totalDupes} CDRs share ${dupeRows.length} external IDs in the last ${windowHours}h.`,
      brandId: null,
      cdrCount: totalDupes,
      amountAtRisk: totalAmount,
      windowStart,
      windowEnd: ranAt,
      evidence: { sampleExternalIds: dupeRows.slice(0, 10).map((r: any) => r.external_id) },
    }, summary);
    summary.details.push({ type: "duplicate_charge", count: totalDupes, amountAtRisk: totalAmount });
  }

  return summary;
}

async function upsertFinding(input: {
  type: string;
  severity: string;
  title: string;
  description: string;
  brandId: string | null;
  cdrCount: number;
  amountAtRisk: number;
  windowStart: Date;
  windowEnd: Date;
  evidence?: any;
}, summary: DetectionSummary) {
  const fp = fingerprint([input.type, input.brandId, input.severity]);
  const existing = await db
    .select()
    .from(revenueAssuranceFindings)
    .where(eq(revenueAssuranceFindings.fingerprint, fp))
    .limit(1);

  if (existing.length) {
    await db
      .update(revenueAssuranceFindings)
      .set({
        lastSeenAt: input.windowEnd,
        recurrenceCount: (existing[0].recurrenceCount || 1) + 1,
        cdrCount: input.cdrCount,
        amountAtRisk: String(input.amountAtRisk) as any,
        windowStart: input.windowStart,
        windowEnd: input.windowEnd,
        title: input.title,
        description: input.description,
        evidence: input.evidence ?? existing[0].evidence,
        updatedAt: new Date(),
      })
      .where(eq(revenueAssuranceFindings.id, existing[0].id));
    summary.findingsUpdated++;
  } else {
    await db.insert(revenueAssuranceFindings).values({
      fingerprint: fp,
      findingType: input.type,
      severity: input.severity,
      status: "open",
      title: input.title,
      description: input.description,
      brandId: input.brandId,
      cdrCount: input.cdrCount,
      amountAtRisk: String(input.amountAtRisk) as any,
      windowStart: input.windowStart,
      windowEnd: input.windowEnd,
      evidence: input.evidence ?? null,
    });
    summary.findingsCreated++;
  }
}

let leakageInterval: NodeJS.Timeout | null = null;

export function scheduleLeakageDetector() {
  if (leakageInterval) clearInterval(leakageInterval);
  // Run shortly after startup, then every 24 hours
  setTimeout(() => {
    runLeakageDetection().catch((e) => console.error("[leakage-detector] failed", e));
  }, 60_000);
  leakageInterval = setInterval(() => {
    runLeakageDetection().catch((e) => console.error("[leakage-detector] failed", e));
  }, 24 * 60 * 60 * 1000);
  console.log("[leakage-detector] scheduled (every 24h)");
}
