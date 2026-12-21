import { db } from "@shared/db";
import { sql } from "drizzle-orm";

// Hardcoded list of known cellular carrier ISP substrings used to reclassify
// rows mis-tagged as "WiFi". Kept as a module-private constant — never
// concatenated with user input — but we still bind each value as a SQL
// parameter and use the safe `sql` template tag (no `sql.raw`) to keep
// any future contributor from accidentally introducing injection.
const CARRIER_PATTERNS: readonly string[] = [
  "telus", "bell canada", "bell mobility", "rogers", "koodo", "fido",
  "virgin mobile", "freedom mobile", "chatr", "lucky mobile", "public mobile",
  "sasktel", "videotron",
  "at&t", "verizon", "t-mobile", "sprint", "us cellular", "cricket",
  "metro by t-mobile", "boost mobile", "mint mobile", "visible",
  "vodafone", "telstra", "optus", "softbank",
  "china mobile", "china unicom", "china telecom",
  "sk telecom", "communications inc", "wireless inc", "mobility inc",
];

let hasRun = false;

export async function fixConnectionTypes() {
  if (hasRun) return;
  hasRun = true;

  try {
    // Build a parameterised OR-of-ILIKE predicate. Each pattern is bound
    // as its own SQL parameter via sql.join, so no carrier value is ever
    // concatenated into the SQL text. We deliberately avoid the
    // ILIKE ANY(text[]) form because the neon-http driver mis-encodes JS
    // arrays as records on the wire.
    const likeChunks = CARRIER_PATTERNS.map((p) => sql`isp ILIKE ${`%${p}%`}`);
    const ispPredicate = sql.join(likeChunks, sql` OR `);

    const userLogsResult = await db.execute(sql`
      UPDATE user_logs
         SET connection_type = 'LTE'
       WHERE connection_type = 'WiFi'
         AND isp IS NOT NULL
         AND (${ispPredicate})
    `);

    const activityLogsResult = await db.execute(sql`
      UPDATE user_activity_logs
         SET connection_type = 'LTE'
       WHERE connection_type = 'WiFi'
         AND isp IS NOT NULL
         AND (${ispPredicate})
    `);

    const ulCount = (userLogsResult as any).rowCount || 0;
    const alCount = (activityLogsResult as any).rowCount || 0;

    if (ulCount > 0 || alCount > 0) {
      console.log(`[ConnFix] Updated connection types: ${ulCount} user_logs, ${alCount} activity_logs → LTE`);
    }
  } catch (error) {
    console.error("[ConnFix] Error fixing connection types:", error);
  }
}
