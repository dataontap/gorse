import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createHash } from "node:crypto";
import type { PublicGitActivity } from "@shared/public-website";
import { getGitlabCommitsBetween, isGitlabConfigured } from "./gitlab-activity";

const exec = promisify(execFile);
export const websiteGitProvider = { isConfigured: isGitlabConfigured, commits: getGitlabCommitsBetween };
// Cache is private and short-lived. Nothing in it is anonymously accessible
// until an editor explicitly approves that snapshot as a page revision.
let cached: { at: number; value: PublicGitActivity } | undefined;
export async function captureWebsiteGit(): Promise<PublicGitActivity> {
  if (cached && Date.now() - cached.at < 60_000) return cached.value;
  const now = new Date();
  const from = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 83));
  const base = {
    source: (websiteGitProvider.isConfigured() ? "gitlab" : "local") as "gitlab" | "local", from: from.toISOString(), to: now.toISOString(),
    generatedAt: now.toISOString(), days: [], contributors: [], totalCommits: 0, activeDays: 0,
  };
  try {
    let rows: string[][];
    let incomplete = false;
    if (base.source === "gitlab") {
      // Use the existing strict bounded reader; never combine a partial mirror
      // with local history or label a fallback as the mirror's complete data.
      const commits = await websiteGitProvider.commits(base.from, base.to, { fresh: true });
      rows = commits.map(c => [c.sha, c.date, c.authorEmail]);
    } else {
      const [log, shallow] = await Promise.all([
        exec("git", ["log", "--all", `--since=${from.toISOString()}`, `--until=${now.toISOString()}`, "--format=%H%x09%cI%x09%ae"], { maxBuffer: 20 * 1024 * 1024 }),
        exec("git", ["rev-parse", "--is-shallow-repository"]),
      ]);
      rows = log.stdout.trim().split("\n").filter(Boolean).map(line => line.split("\t"));
      incomplete = shallow.stdout.trim() === "true";
    }
    const days = Array.from({ length: 84 }, (_, i) => ({
      date: new Date(+from + i * 86400000).toISOString().slice(0, 10), commits: 0,
    }));
    const contributors = new Map<string, number>();
    const seen = new Set<string>();
    for (const [sha, timestamp, email] of rows) {
      if (seen.has(sha)) continue;
      seen.add(sha);
      const date = new Date(timestamp);
      if (!Number.isFinite(+date) || date < from || date > now) continue;
      const day = days.find(d => d.date === date.toISOString().slice(0, 10));
      if (!day) continue;
      day.commits++;
      // No private author identity or reversible mapping is returned or stored.
      // Pseudonyms are local to the captured dataset and explicitly approved.
      const identity = createHash("sha256").update(email || "unknown").digest("hex");
      contributors.set(identity, (contributors.get(identity) || 0) + 1);
    }
    const value: PublicGitActivity = {
      ...base, status: "available", incomplete, days,
      contributors: [...contributors.values()].sort((a, b) => b - a).map((commits, i) => ({ name: `Contributor ${i + 1}`, commits })),
      totalCommits: days.reduce((sum, d) => sum + d.commits, 0),
      activeDays: days.filter(d => d.commits > 0).length,
    };
    cached = { at: Date.now(), value };
    return value;
  } catch {
    return { ...base, status: "unavailable", incomplete: true };
  }
}
