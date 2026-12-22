import { z } from "zod";

export const websiteSections = ["about", "guide", "quickstart", "swagger", "oxio-api-specs", "tmf-api-overview", "keys", "tests", "api-audit", "code-deployments", "oxio-integration", "launch-checks"] as const;
export const websiteGitDetailsSchema = z.object({
  recentActivity: z.string().max(20000).default(""),
  releaseTimeline: z.string().max(20000).default(""),
  branchGraphSummary: z.string().max(20000).default(""),
  readmeSummary: z.string().max(20000).default(""),
}).strict();
export const websiteDraftSchema = z.object({
  slug: z.string().min(1).max(100).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  title: z.string().min(1).max(200),
  summary: z.string().max(500).default(""),
  content: z.string().max(100000),
  placement: z.enum(["article", "support", "developer", "home"]).default("article"),
  section: z.enum(websiteSections).optional(),
  assetIds: z.array(z.string().uuid()).max(20).default([]),
  links: z.array(z.object({
    label: z.string().min(1).max(100),
    url: z.string().url().max(1000).refine(v => {
      const u = new URL(v);
      return u.protocol === "https:" && !u.username && !u.password && !u.search && !u.hash;
    }, "Use an HTTPS URL without credentials, query parameters or fragments"),
  }).strict()).max(20).default([]),
  downloadText: z.string().max(100000).default(""),
  gitDetails: websiteGitDetailsSchema.optional(),
  pageFields: z.record(z.string().max(5000)).optional(),
}).strict();
export type WebsiteDraft = z.infer<typeof websiteDraftSchema>;
export type WebsiteAsset = { id: string; title: string; mediaType: string; mimeType: string; expiresAt: string | null; thumbnail: boolean };
export type PublicGitActivity = {
  source: "local" | "github"; from: string; to: string; generatedAt: string;
  incomplete: boolean; status: "available" | "unavailable";
  days: { date: string; commits: number }[];
  contributors: { name: string; commits: number }[];
  totalCommits: number; activeDays: number;
};
export type WebsitePage = WebsiteDraft & { id: string; revision: number; publishedAt?: string; assets: WebsiteAsset[]; git?: PublicGitActivity; builtinKey?: string };
export type WebsiteRecord = { id: string; sourceKind: string; sourceId: string | null; draft: WebsiteDraft; version: number; liveRevision: number | null; updatedAt: string; git?: PublicGitActivity; builtinKey?: string; liveSlug?: string; livePath?: string };
export type WebsiteInventoryEntry = { key: string; title: string; publicPath: string; builtinKey?: string; record?: WebsiteRecord };
