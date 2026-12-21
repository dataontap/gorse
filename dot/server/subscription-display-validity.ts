import { sql } from "drizzle-orm";
import { db } from "@shared/db";

/**
 * Read-only line validity, not a billing schedule or carrier entitlement.
 * Anchor to the immutable purchase reservation time, never recovery/read time.
 * Missing historical line/environment attribution is intentionally excluded.
 */
export async function getTopUpDisplayValidity(
  userId: string,
  environment: string,
  database: Pick<typeof db, "execute"> = db,
): Promise<Map<number, string>> {
  const result = await database.execute(sql`
    SELECT b.id, (MAX(t.created_at) + interval '720 hours')::text AS valid_until
    FROM user_subscriptions b
    JOIN oxio_lines l ON l.subscription_id=b.id AND l.user_id=b.user_id
      AND l.archived_at IS NULL AND l.oxio_environment=${environment}
    JOIN user_subscriptions t ON t.user_id=b.user_id AND t.plan_id=b.plan_id
      AND t.metadata->>'topUpOf'=b.id::text
      AND t.metadata->>'lineId'=l.line_id
      AND t.metadata->>'carrierEnvironment'=l.oxio_environment
    WHERE b.user_id=${userId} AND b.status='active'
      AND COALESCE(b.metadata->>'topUp','false')<>'true'
      AND t.status='active' AND t.metadata->>'topUp'='true'
      AND t.metadata->>'attachOutcome'='attached'
      AND t.created_at IS NOT NULL
      AND EXISTS (
        SELECT 1 FROM orders o WHERE o.subscription_id=t.id
          AND o.user_id=t.user_id AND o.plan_id=t.plan_id
          AND o.order_type='topup_activated' AND o.status='completed'
      )
    GROUP BY b.id
  `);
  return new Map((result.rows as Array<{ id: number; valid_until: string }>).flatMap(row => {
    const text = row.valid_until.replace(" ", "T");
    const date = new Date(text + (/(Z|[+-]\d\d(:?\d\d)?)$/.test(text) ? "" : "Z"));
    return Number.isFinite(date.getTime()) ? [[Number(row.id), date.toISOString()] as const] : [];
  }));
}
