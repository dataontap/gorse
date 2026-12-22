import { Router, type Request, type Response } from "express";
import * as fs from "fs";
import * as path from "path";
import { requireAdmin } from "./middleware/auth";
import {
  getLocalActivityPeriod,
  getOverviewStats,
  getRecentCommits,
  getCommitHeatmap,
  getContributors,
  getBranches,
  getDeployments,
  getReadme,
  getReadmeFull,
  getCommitGraph,
} from "./git-activity";
import {
  getGithubActivityPeriod,
  isGithubConfigured,
  getGithubOverviewStats,
  getGithubRecentCommits,
  getGithubHeatmap,
  getGithubContributors,
  getGithubBranches,
  getGithubDeployments,
  getGithubCommitGraph,
  GITHUB_REPO_URL,
} from "./github-activity";
import {
  parseActivityPeriodHours,
  type ActivityPeriodHours,
} from "@shared/git-activity-period";

export const gitActivityRouter = Router();

gitActivityRouter.use(requireAdmin);

function hasLocalGit(): boolean {
  try {
    return fs.existsSync(path.join(process.cwd(), ".git"));
  } catch {
    return false;
  }
}

/**
 * Prefer GitHub whenever it is connected; fall back to local git only
 * when GitHub is unavailable AND a .git directory exists (dev). Return a clear
 * error payload (never silent zeros) when neither source works.
 */
function sendWithSource<A, B>(res: Response, githubFn: () => Promise<A>, localFn: () => Promise<B>) {
  (async () => {
    let githubError: string | null = null;
    if (isGithubConfigured()) {
      try {
        const data = await githubFn();
        res.setHeader("X-Activity-Source", "github");
        res.json(data);
        return;
      } catch (err: any) {
        githubError = err?.message || String(err);
        console.error(`[git-activity] GitHub source failed: ${githubError}`);
      }
    }
    if (hasLocalGit()) {
      try {
        const data = await localFn();
        res.setHeader("X-Activity-Source", "local");
        res.json(data);
        return;
      } catch (err: any) {
        res.status(502).json({
          error: "git_activity_unavailable",
          message: `GitHub: ${githubError || "GitHub is not connected"}; local git: ${err?.message || String(err)}`,
          repoUrl: GITHUB_REPO_URL,
        });
        return;
      }
    }
    res.status(502).json({
      error: "git_activity_unavailable",
      message: githubError
        ? `GitHub is unreachable (${githubError}) and no local git repository is available.`
        : "GitHub is not connected and no local git repository is available.",
      repoUrl: GITHUB_REPO_URL,
    });
  })();
}

gitActivityRouter.get("/overview", (_req: Request, res: Response) =>
  sendWithSource(
    res,
    () => getGithubOverviewStats(),
    async () => ({ ...(await getOverviewStats()), source: "local" as const, repoUrl: GITHUB_REPO_URL }),
  ),
);

gitActivityRouter.get("/commits", (req: Request, res: Response) => {
  const limit = Math.min(Math.max(parseInt(String(req.query.limit || "50")) || 50, 1), 200);
  sendWithSource(res, () => getGithubRecentCommits(limit), () => getRecentCommits(limit));
});

gitActivityRouter.get("/heatmap", (req: Request, res: Response) => {
  const days = Math.min(Math.max(parseInt(String(req.query.days || "84")) || 84, 7), 365);
  sendWithSource(res, () => getGithubHeatmap(days), () => getCommitHeatmap(days));
});

gitActivityRouter.get("/contributors", (req: Request, res: Response) => {
  const days = Math.min(Math.max(parseInt(String(req.query.days || "30")) || 30, 1), 365);
  const limit = Math.min(Math.max(parseInt(String(req.query.limit || "25")) || 25, 1), 100);
  sendWithSource(res, () => getGithubContributors(days, limit), () => getContributors(days, limit));
});

gitActivityRouter.get("/branches", (req: Request, res: Response) => {
  // limit is optional; when omitted, GitHub returns ALL branches.
  const rawLimit = parseInt(String(req.query.limit || "0")) || 0;
  const limit = rawLimit > 0 ? Math.min(rawLimit, 500) : 0;
  sendWithSource(
    res,
    () => getGithubBranches(limit),
    () => getBranches(limit > 0 ? limit : 100),
  );
});

gitActivityRouter.get("/deployments", (req: Request, res: Response) => {
  const limit = Math.min(Math.max(parseInt(String(req.query.limit || "20")) || 20, 1), 100);
  sendWithSource(res, () => getGithubDeployments(limit), () => getDeployments(limit));
});

gitActivityRouter.get("/graph", (req: Request, res: Response) => {
  const limit = Math.min(Math.max(parseInt(String(req.query.limit || "20")) || 20, 1), 100);
  sendWithSource(res, () => getGithubCommitGraph(limit), () => getCommitGraph(limit));
});

/**
 * Return one internally consistent period snapshot. Unlike the legacy
 * endpoints this is deliberately one response: every card, list, and graph
 * was computed from the same server-side, minute-aligned half-open range.
 */
gitActivityRouter.get("/period", (req: Request, res: Response) => {
  res.setHeader("Cache-Control", "no-store");
  const requested = req.query.hours === undefined ? "24" : String(req.query.hours);
  const hours = parseActivityPeriodHours(requested);
  if (hours === null) {
    res.status(400).json({
      error: "invalid_activity_period",
      message: "hours must be one of 1, 6, 12, 24, 48, 168, or 720",
      allowedHours: [1, 6, 12, 24, 48, 168, 720],
    });
    return;
  }

  (async () => {
    let githubError: string | null = null;
    if (isGithubConfigured()) {
      try {
        const snapshot = await getGithubActivityPeriod(hours as ActivityPeriodHours, req.query.refresh === "1");
        res.setHeader("X-Activity-Source", "github");
        res.json(snapshot);
        return;
      } catch (error: any) {
        githubError = error?.message || String(error);
        console.error(`[git-activity] GitHub period source failed: ${githubError}`);
      }
    }
    if (hasLocalGit()) {
      try {
        const snapshot = await getLocalActivityPeriod(hours as ActivityPeriodHours, GITHUB_REPO_URL, req.query.refresh === "1");
        const errors = githubError
          ? [`GitHub period source failed: ${githubError}`, ...snapshot.errors]
          : snapshot.errors;
        const fallback = githubError
          ? {
              ...snapshot,
              incomplete: true,
              error: errors[0] || null,
              errors,
              status: { stale: snapshot.stale, incomplete: true, error: errors[0] || null, errors },
            }
          : snapshot;
        res.setHeader("X-Activity-Source", "local");
        res.json(fallback);
        return;
      } catch (error: any) {
        const localError = error?.message || String(error);
        const errors = [
          ...(githubError ? [`GitHub period source failed: ${githubError}`] : []),
          `local git period source failed: ${localError}`,
        ];
        res.status(502).json({
          error: "git_activity_unavailable",
          message: errors.join("; "),
          source: null,
          repoUrl: GITHUB_REPO_URL,
          stale: false,
          incomplete: true,
          status: { stale: false, incomplete: true, error: errors[0] || null, errors },
          errors,
        });
        return;
      }
    }
    const errors = [
      ...(githubError ? [`GitHub period source failed: ${githubError}`] : ["GitHub is not connected"]),
      "no local git repository is available",
    ];
    res.status(502).json({
      error: "git_activity_unavailable",
      message: errors.join("; "),
      source: null,
      repoUrl: GITHUB_REPO_URL,
      stale: false,
      incomplete: true,
      status: { stale: false, incomplete: true, error: errors[0] || null, errors },
      errors,
    });
  })().catch((error: any) => {
    const message = error?.message || String(error);
    if (!res.headersSent) {
      res.status(502).json({
        error: "git_activity_unavailable",
        message,
        source: null,
        repoUrl: GITHUB_REPO_URL,
        stale: false,
        incomplete: true,
        status: { stale: false, incomplete: true, error: message, errors: [message] },
        errors: [message],
      });
    }
  });
});

gitActivityRouter.get("/readme", (_req: Request, res: Response) => {
  getReadme()
    .then((data) => res.json(data))
    .catch((err: any) => res.status(500).json({ error: "readme_failed", message: err?.message }));
});

gitActivityRouter.get("/readme/full", (_req: Request, res: Response) => {
  getReadmeFull()
    .then((content) => res.json({ content }))
    .catch((err: any) => res.status(500).json({ error: "readme_failed", message: err?.message }));
});
