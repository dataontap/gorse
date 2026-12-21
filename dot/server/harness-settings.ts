// AI Harness org security posture (Task #635).
//
// One org-level setting, persisted in ai_harness_settings (single-row table).
// Postures — adapted from QM's Strict / Auto / Dangerous:
//   - "strict": EVERY harness tool call (reads included) requires an explicit
//     user confirmation turn. Enforced in ai-tools/registry.ts executeTool.
//   - "auto":   current per-tool `requiresConfirmation` behavior (default).
//   - "dangerous" (QM's auto-approve-everything) is documented but DISABLED
//     on this platform: the server refuses to persist it. Hard denials of
//     destructive tools apply in every posture regardless.

import { sessionPool } from "@shared/db";

export type HarnessPosture = "strict" | "auto";

export const HARNESS_POSTURES: HarnessPosture[] = ["strict", "auto"];

const CACHE_TTL_MS = 10_000;
let cached: { posture: HarnessPosture; at: number } | null = null;
let testOverride: HarnessPosture | null = null;

// Test hook — lets the suite exercise posture enforcement without a DB row.
export function __setHarnessPostureForTests(p: HarnessPosture | null): void {
  testOverride = p;
  cached = null;
}

export async function getHarnessPosture(): Promise<HarnessPosture> {
  if (testOverride) return testOverride;
  const now = Date.now();
  if (cached && now - cached.at < CACHE_TTL_MS) return cached.posture;
  try {
    const r = await sessionPool.query(
      `SELECT posture FROM ai_harness_settings WHERE id = 1`,
    );
    const p = r.rows[0]?.posture === "strict" ? "strict" : "auto";
    cached = { posture: p, at: now };
    return p;
  } catch {
    return "auto";
  }
}

export async function setHarnessPosture(
  posture: string,
  updatedBy: string,
): Promise<HarnessPosture> {
  if (posture === "dangerous") {
    throw Object.assign(
      new Error(
        "The 'dangerous' posture (auto-approve everything) is documented but disabled on this platform.",
      ),
      { status: 400 },
    );
  }
  if (posture !== "strict" && posture !== "auto") {
    throw Object.assign(new Error("posture must be 'strict' or 'auto'"), { status: 400 });
  }
  await sessionPool.query(
    `INSERT INTO ai_harness_settings (id, posture, updated_by, updated_at)
     VALUES (1, $1, $2, NOW())
     ON CONFLICT (id) DO UPDATE SET posture = $1, updated_by = $2, updated_at = NOW()`,
    [posture, updatedBy],
  );
  cached = { posture, at: Date.now() };
  return posture;
}
