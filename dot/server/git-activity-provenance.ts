import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { GitActivityPeriodSnapshot } from "@shared/git-activity-period";

/** Build evidence is packaged separately: production does not need .git. */
export function expectedRepositoryRevision(): string | null {
  if (process.env.NODE_ENV !== "production") {
    try {
      return execFileSync("git", ["rev-parse", "main"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    } catch { /* No authoritative local ref available. */ }
    return null;
  }
  try {
    const value = JSON.parse(readFileSync(join(process.cwd(), "dist/repository-revision.json"), "utf8"));
    if (/^[a-f0-9]{40}$/.test(value.sha)) return value.sha;
  } catch { /* Build revision is unavailable: keep provenance unverified. */ }
  return null;
}

export function repositoryProvenance(
  branch: string, tipSha: string | null, fetchedAt: string, expectedSha = expectedRepositoryRevision(),
): NonNullable<GitActivityPeriodSnapshot["provenance"]> {
  const synchronization = !expectedSha || !tipSha ? "unverified" : expectedSha === tipSha ? "matched" : "different";
  return {
    branch, tipSha, fetchedAt, expectedSha, synchronization,
    message: synchronization === "matched"
      ? "Source tip matches the checkout/build revision at fetch time; this is not production deployment proof."
      : synchronization === "different"
        ? "Source tip differs from the checkout/build revision. Ahead, behind or divergent history is not established by this comparison."
        : "Synchronization with authoritative development history is unverified. An old commit date alone does not prove the mirror is behind.",
  };
}
