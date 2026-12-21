import { sessionPool } from "@shared/db";
import { STARTER_SCENARIOS } from "@shared/walkthrough-starters";
// ---------------------------------------------------------------------------
// Starter scenario catalog (idempotent seed; slugs are stable keys)
// ---------------------------------------------------------------------------

/** Idempotent: inserts starter scenarios that don't exist yet (by slug). */
export async function seedWalkthroughScenarios(): Promise<void> {
  for (const s of STARTER_SCENARIOS) {
    await sessionPool.query(
      `INSERT INTO walkthrough_scenarios (slug, title, description, role, feature_area, steps, sort_order)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)
         ON CONFLICT (slug) DO NOTHING`,
      [
        s.slug,
        s.title,
        s.description,
        s.role,
        s.featureArea,
        JSON.stringify(s.steps),
        s.sortOrder,
      ],
    );
  }
}
