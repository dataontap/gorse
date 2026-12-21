// Task #704 — targeted coverage for greeting-line resolution.
//
// A first-day user can have a NEWER non-active line (pending / suspended /
// deactivated) on top of their activated first line. The greeting must be
// SMS'd to the ACTIVATED/ACTIVE current-environment line — never the newest
// row regardless of status — and resolve to "no line" (in-app fallback) when
// no active line exists at all.
//
// Run: npx tsx scripts/check-greeting-line.ts

import { randomUUID } from "crypto";
import { db } from "../shared/db";
import { users, oxioLines } from "../shared/schema";
import { eq } from "drizzle-orm";
import { resolveActiveLineForGreeting } from "../server/oxio-agent-actions";
import { getOxioConfig } from "../server/oxio-client";

const env = getOxioConfig().environment;
const tag = randomUUID().slice(0, 8);
const email = `greeting-check-${tag}@wnoc-demo.example`;

let failures = 0;
function assert(cond: boolean, label: string) {
  if (cond) console.log(`PASS: ${label}`);
  else {
    failures++;
    console.error(`FAIL: ${label}`);
  }
}

async function main() {
  // Seed a temp user with three lines: old ACTIVATED, newer PENDING (current
  // env), and a newest ACTIVATED row in the WRONG environment.
  await db.insert(users).values({ email, name: `Greeting Check ${tag}`, role: "user" } as any);
  const [user] = await db.select().from(users).where(eq(users.email, email));
  if (!user) throw new Error("temp user insert failed");

  const mkLine = (suffix: string, status: string, lineEnv: string, createdAt: Date) =>
    db.insert(oxioLines).values({
      userId: user.id,
      oxioEndUserId: `check-eu-${tag}`,
      lineId: `check-line-${tag}-${suffix}`,
      countryCode: "US",
      phoneNumber: `+1555000${suffix}`,
      status,
      oxioEnvironment: lineEnv,
      createdAt,
    } as any);

  try {
    const now = Date.now();
    await mkLine("1111", "ACTIVATED", env, new Date(now - 3 * 3600_000));
    await mkLine("2222", "PENDING", env, new Date(now - 1 * 3600_000));
    await mkLine("3333", "ACTIVATED", env === "staging" ? "production" : "staging", new Date(now));

    const resolved = await resolveActiveLineForGreeting(user.id);
    assert(
      resolved.lineId === `check-line-${tag}-1111`,
      `picks the ACTIVATED current-env line over a newer PENDING line (got ${resolved.lineId})`,
    );
    assert(resolved.phoneNumber === "+15550001111", "returns the active line's own phone number");

    // Flip the active line to DEACTIVATED → no qualifying line → in-app path.
    await db
      .update(oxioLines)
      .set({ status: "DEACTIVATED" })
      .where(eq(oxioLines.lineId, `check-line-${tag}-1111`));
    const none = await resolveActiveLineForGreeting(user.id);
    assert(
      none.lineId === null && none.phoneNumber === null,
      "resolves to no line (in-app fallback) when no ACTIVATED/ACTIVE current-env line exists",
    );
  } finally {
    await db.delete(oxioLines).where(eq(oxioLines.userId, user.id));
    await db.delete(users).where(eq(users.id, user.id));
  }

  if (failures > 0) {
    console.error(`${failures} check(s) failed`);
    process.exit(1);
  }
  console.log("All greeting-line resolution checks passed.");
  process.exit(0);
}

main().catch((err) => {
  console.error("check-greeting-line crashed:", err);
  process.exit(1);
});
