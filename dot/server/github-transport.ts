import { ReplitConnectors } from "@replit/connectors-sdk";

/** The repository shown in the app, and the branch Dot is developed on. */
export const GITHUB_REPOSITORY = "dataontap/gorse";
// GitHub's main still holds the old Gorse code. Change this to "main" once this
// branch is merged there.
export const GITHUB_BRANCH = process.env.GITHUB_ACTIVITY_BRANCH || "migration/dot-20261221";

export function githubTransportConfigured(): boolean {
  return Boolean(process.env.REPLIT_CONNECTORS_HOSTNAME);
}

// Read-only: GET requests and GraphQL queries. The connection stays server-side.
function rest(path: string): Promise<Response> {
  return new ReplitConnectors().proxy("github-source-control", `/repos/${GITHUB_REPOSITORY}${path}`, {
    method: "GET", signal: AbortSignal.timeout(20_000),
  });
}

async function repositoryQuery(fields: string): Promise<Record<string, any>> {
  const [owner, name] = GITHUB_REPOSITORY.split("/");
  const response = await new ReplitConnectors().proxy("github-source-control", "/graphql", {
    method: "POST", signal: AbortSignal.timeout(20_000),
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ query: `query{repository(owner:${JSON.stringify(owner)},name:${JSON.stringify(name)}){${fields}}}` }),
  });
  const body: any = await response.json().catch(() => null);
  if (!response.ok || body?.errors?.length || !body?.data?.repository) {
    throw new Error(`GitHub details query failed: ${body?.errors?.[0]?.message || response.status}`);
  }
  return body.data.repository;
}

/** Fetch extra fields for many objects in as few queries as possible. */
async function details(selections: string[]): Promise<any[]> {
  const found: any[] = [];
  for (let start = 0; start < selections.length; start += 50) {
    const batch = selections.slice(start, start + 50);
    const data = await repositoryQuery(batch.map((selection, i) => `n${i}:${selection}`).join(" "));
    batch.forEach((_, i) => found.push(data[`n${i}`]));
  }
  return found;
}

function commitSelection(sha: string, fields: string): string {
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error("GitHub returned an invalid commit id");
  return `object(oid:"${sha}"){... on Commit{${fields}}}`;
}

const TIP_FIELDS = "messageHeadline committedDate author{name}";
function tip(sha: string, commit: any) {
  if (!commit?.committedDate) throw new Error("GitHub returned a reference without commit details");
  return {
    id: sha, short_id: sha.slice(0, 7), title: commit.messageHeadline,
    author_name: commit.author?.name || "", committed_date: commit.committedDate, created_at: commit.committedDate,
  };
}

/**
 * Read one page of repository activity in the shape the activity reader uses.
 * `path` is /commits, /branches, /tags, /compare/a...b, or "" for totals.
 */
export async function fetchGithubActivity(path: string, params: Record<string, string>): Promise<Response> {
  if (path === "") {
    const data = await repositoryQuery(
      `ref(qualifiedName:${JSON.stringify(`refs/heads/${GITHUB_BRANCH}`)}){target{... on Commit{history{totalCount}}}}`);
    return Response.json({ statistics: { commit_count: data.ref?.target?.history?.totalCount ?? null } });
  }
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (key !== "with_stats") query.set(key === "ref_name" ? "sha" : key, value);
  }
  const response = await rest(`${path}?${query}`);
  if (!response.ok || path.startsWith("/compare/")) return response;
  const rows = await response.json() as any;
  if (!Array.isArray(rows)) return Response.json(rows);

  const headers: Record<string, string> = {};
  if (/rel="next"/.test(response.headers.get("link") || "")) headers["x-next-page"] = String(Number(params.page || "1") + 1);

  if (path === "/commits") {
    const stats = params.with_stats === "true"
      ? await details(rows.map((row) => commitSelection(row.sha, "additions deletions"))) : [];
    return Response.json(rows.map((row, i) => ({
      id: row.sha, short_id: row.sha.slice(0, 7), title: String(row.commit.message || "").split("\n")[0],
      author_name: row.commit.author?.name || "", author_email: row.commit.author?.email || "",
      created_at: row.commit.committer?.date, parent_ids: (row.parents || []).map((parent: any) => parent.sha),
      ...(stats[i] ? { stats: stats[i] } : {}),
    })), { headers });
  }
  const tips = await details(rows.map((row) => commitSelection(row.commit.sha, TIP_FIELDS)));
  if (path === "/branches") {
    return Response.json(rows.map((row, i) => ({
      name: row.name, default: row.name === GITHUB_BRANCH, commit: tip(row.commit.sha, tips[i]),
    })), { headers });
  }
  if (path === "/tags") {
    const tagged = await details(rows.map((row) =>
      `ref(qualifiedName:${JSON.stringify(`refs/tags/${row.name}`)}){target{... on Tag{tagger{date}}}}`));
    const releases = await details(rows.map((row) => `release(tagName:${JSON.stringify(row.name)}){publishedAt}`));
    return Response.json(rows.map((row, i) => ({
      name: row.name, commit: tip(row.commit.sha, tips[i]),
      taggerdate: tagged[i]?.target?.tagger?.date || undefined,
      release: releases[i]?.publishedAt ? { released_at: releases[i].publishedAt } : null,
    })), { headers });
  }
  throw new Error(`Unsupported GitHub activity path: ${path}`);
}

/** Replaceable in tests, so reader behaviour is checked without a network. */
export const githubActivity = { fetch: fetchGithubActivity };
