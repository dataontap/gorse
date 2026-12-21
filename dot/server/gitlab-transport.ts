import { ReplitConnectors } from "@replit/connectors-sdk";

/** Explicit selection prevents a revoked manual token from silently switching
 * identities. The configured connection is server-side and never reaches UI. */
export function gitlabTransport(): "token" | "connector" {
  const mode = process.env.GITLAB_ACTIVITY_TRANSPORT || "token";
  if (mode !== "token" && mode !== "connector") throw new Error("Unsupported GitLab activity transport");
  return mode;
}

export function gitlabTransportConfigured(): boolean {
  return gitlabTransport() === "connector" || Boolean(process.env.GITLAB_TOKEN);
}

export async function fetchGitlabActivity(
  apiBase: string, project: string, pathname: string, params: Record<string, string>,
): Promise<Response> {
  const route = `/projects/${encodeURIComponent(project)}${pathname}`;
  const query = new URLSearchParams(params).toString();
  if (gitlabTransport() === "connector") {
    // This connection's base already ends in /api/v4. Never add it twice.
    return new ReplitConnectors().proxy("gitlab-source-control", `${route}${query ? `?${query}` : ""}`, {
      method: "GET",
      signal: AbortSignal.timeout(20_000),
    });
  }
  const token = process.env.GITLAB_TOKEN;
  if (!token) throw new Error("GITLAB_TOKEN is not configured");
  const url = new URL(`${apiBase}${route}`);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  return fetch(url, { headers: { "PRIVATE-TOKEN": token }, signal: AbortSignal.timeout(20_000) });
}
