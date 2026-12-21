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
  getGitlabActivityPeriod,
  isGitlabConfigured,
  getGitlabOverviewStats,
  getGitlabRecentCommits,
  getGitlabHeatmap,
  getGitlabContributors,
  getGitlabBranches,
  getGitlabDeployments,
  getGitlabCommitGraph,
  GITLAB_REPO_URL,
} from "./gitlab-activity";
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
 * Prefer GitLab whenever the token is configured; fall back to local git only
 * when GitLab is unavailable AND a .git directory exists (dev). Return a clear
 * error payload (never silent zeros) when neither source works.
 */
function sendWithSource<A, B>(res: Response, gitlabFn: () => Promise<A>, localFn: () => Promise<B>) {
  (async () => {
    let gitlabError: string | null = null;
    if (isGitlabConfigured()) {
      try {
        const data = await gitlabFn();
        res.setHeader("X-Activity-Source", "gitlab");
        res.json(data);
        return;
      } catch (err: any) {
        gitlabError = err?.message || String(err);
        console.error(`[git-activity] GitLab source failed: ${gitlabError}`);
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
          message: `GitLab: ${gitlabError || "GITLAB_TOKEN not configured"}; local git: ${err?.message || String(err)}`,
          repoUrl: GITLAB_REPO_URL,
        });
        return;
      }
    }
    res.status(502).json({
      error: "git_activity_unavailable",
      message: gitlabError
        ? `GitLab is unreachable (${gitlabError}) and no local git repository is available.`
        : "GITLAB_TOKEN is not configured and no local git repository is available.",
      repoUrl: GITLAB_REPO_URL,
    });
  })();
}

gitActivityRouter.get("/overview", (_req: Request, res: Response) =>
  sendWithSource(
    res,
    () => getGitlabOverviewStats(),
    async () => ({ ...(await getOverviewStats()), source: "local" as const, repoUrl: GITLAB_REPO_URL }),
  ),
);

gitActivityRouter.get("/commits", (req: Request, res: Response) => {
  const limit = Math.min(Math.max(parseInt(String(req.query.limit || "50")) || 50, 1), 200);
  sendWithSource(res, () => getGitlabRecentCommits(limit), () => getRecentCommits(limit));
});

gitActivityRouter.get("/heatmap", (req: Request, res: Response) => {
  const days = Math.min(Math.max(parseInt(String(req.query.days || "84")) || 84, 7), 365);
  sendWithSource(res, () => getGitlabHeatmap(days), () => getCommitHeatmap(days));
});

gitActivityRouter.get("/contributors", (req: Request, res: Response) => {
  const days = Math.min(Math.max(parseInt(String(req.query.days || "30")) || 30, 1), 365);
  const limit = Math.min(Math.max(parseInt(String(req.query.limit || "25")) || 25, 1), 100);
  sendWithSource(res, () => getGitlabContributors(days, limit), () => getContributors(days, limit));
});

gitActivityRouter.get("/branches", (req: Request, res: Response) => {
  // limit is optional; when omitted, GitLab returns ALL branches.
  const rawLimit = parseInt(String(req.query.limit || "0")) || 0;
  const limit = rawLimit > 0 ? Math.min(rawLimit, 500) : 0;
  sendWithSource(
    res,
    () => getGitlabBranches(limit),
    () => getBranches(limit > 0 ? limit : 100),
  );
});

gitActivityRouter.get("/deployments", (req: Request, res: Response) => {
  const limit = Math.min(Math.max(parseInt(String(req.query.limit || "20")) || 20, 1), 100);
  sendWithSource(res, () => getGitlabDeployments(limit), () => getDeployments(limit));
});

gitActivityRouter.get("/graph", (req: Request, res: Response) => {
  const limit = Math.min(Math.max(parseInt(String(req.query.limit || "20")) || 20, 1), 100);
  sendWithSource(res, () => getGitlabCommitGraph(limit), () => getCommitGraph(limit));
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
    let gitlabError: string | null = null;
    if (isGitlabConfigured()) {
      try {
        const snapshot = await getGitlabActivityPeriod(hours as ActivityPeriodHours, req.query.refresh === "1");
        res.setHeader("X-Activity-Source", "gitlab");
        res.json(snapshot);
        return;
      } catch (error: any) {
        gitlabError = error?.message || String(error);
        console.error(`[git-activity] GitLab period source failed: ${gitlabError}`);
      }
    }
    if (hasLocalGit()) {
      try {
        const snapshot = await getLocalActivityPeriod(hours as ActivityPeriodHours, GITLAB_REPO_URL, req.query.refresh === "1");
        const errors = gitlabError
          ? [`GitLab period source failed: ${gitlabError}`, ...snapshot.errors]
          : snapshot.errors;
        const fallback = gitlabError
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
          ...(gitlabError ? [`GitLab period source failed: ${gitlabError}`] : []),
          `local git period source failed: ${localError}`,
        ];
        res.status(502).json({
          error: "git_activity_unavailable",
          message: errors.join("; "),
          source: null,
          repoUrl: GITLAB_REPO_URL,
          stale: false,
          incomplete: true,
          status: { stale: false, incomplete: true, error: errors[0] || null, errors },
          errors,
        });
        return;
      }
    }
    const errors = [
      ...(gitlabError ? [`GitLab period source failed: ${gitlabError}`] : ["GITLAB_TOKEN is not configured"]),
      "no local git repository is available",
    ];
    res.status(502).json({
      error: "git_activity_unavailable",
      message: errors.join("; "),
      source: null,
      repoUrl: GITLAB_REPO_URL,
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
        repoUrl: GITLAB_REPO_URL,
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
