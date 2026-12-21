import { Fragment, useEffect } from "react";
import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Download, ArrowUpRight } from "lucide-react";
import type { WebsitePage, WebsiteAsset, PublicGitActivity, WebsiteDraft } from "@shared/public-website";

export const websiteGitReviewFields = [
  { key: "recentActivity", label: "Reviewed recent activity", empty: "No reviewed recent activity published." },
  { key: "releaseTimeline", label: "Reviewed release notes / inferred events", empty: "No reviewed release notes / inferred events published." },
  { key: "branchGraphSummary", label: "Reviewed branch graph summary", empty: "No reviewed branch graph summary published." },
  { key: "readmeSummary", label: "Reviewed README summary", empty: "No reviewed README summary published." },
] as const;

export function WebsiteGitDetails({ details }: { details?: WebsiteDraft["gitDetails"] }) {
  return <section aria-label="Individually reviewed Git summaries">
    <div className="ow-note">These are individually reviewed editorial summaries, not a live repository feed. Release notes / inferred events are not verified production deployments and do not establish deployment success.</div>
    {websiteGitReviewFields.map(field => <section className="ow-review" key={field.key}><h3>{field.label}</h3>{details?.[field.key]?.trim() ? <SafeWebsiteMarkdown content={details[field.key]} /> : <p className="ow-muted">{field.empty}</p>}</section>)}
  </section>;
}

export function WebsiteMetadata({ title, description, preview = false }: { title: string; description: string; preview?: boolean }) {
  useEffect(() => {
    const previousTitle = document.title;
    document.title = `${title} · Dot`;
    const tags: { element: HTMLMetaElement; previous: string | null; created: boolean }[] = [];
    for (const [name, content] of [["description", description], ["robots", preview ? "noindex, nofollow" : "index, follow"]]) {
      let element = document.querySelector<HTMLMetaElement>(`meta[name="${name}"]`);
      const created = !element;
      if (!element) { element = document.createElement("meta"); element.name = name; document.head.appendChild(element); }
      tags.push({ element, previous: element.getAttribute("content"), created });
      element.content = content;
    }
    return () => { document.title = previousTitle; tags.forEach(({ element, previous, created }) => { if (created) element.remove(); else if (previous !== null) element.content = previous; else element.removeAttribute("content"); }); };
  }, [title, description, preview]);
  return null;
}

function Inline({ text }: { text: string }) {
  // Deliberately not a full Markdown interpreter: links, HTML and images remain inert text.
  return <>{text.split(/(`[^`]+`|\*\*[^*]+\*\*)/g).map((part, index) => part.startsWith("`") ? <code key={index}>{part.slice(1, -1)}</code> : part.startsWith("**") ? <strong key={index}>{part.slice(2, -2)}</strong> : <Fragment key={index}>{part}</Fragment>)}</>;
}
export function SafeWebsiteMarkdown({ content }: { content: string }) {
  const blocks = content.replace(/\r\n/g, "\n").split(/(```[\s\S]*?```)/g);
  return <div className="ow-prose">{blocks.map((block, index) => block.startsWith("```") ? <pre key={index}><code>{block.replace(/^```[^\n]*\n?/, "").replace(/```$/, "")}</code></pre> : <Fragment key={index}>{block.split(/\n\n+/).filter(Boolean).map((paragraph, i) => {
    if (paragraph.startsWith("### ")) return <h3 key={i}><Inline text={paragraph.slice(4)} /></h3>;
    if (paragraph.startsWith("## ")) return <h2 key={i}><Inline text={paragraph.slice(3)} /></h2>;
    if (paragraph.startsWith("# ")) return <h2 key={i}><Inline text={paragraph.slice(2)} /></h2>;
    if (paragraph.startsWith("> ")) return <blockquote key={i}><Inline text={paragraph.replace(/^> /gm, "")} /></blockquote>;
    if (/^[-*] /.test(paragraph)) return <ul key={i}>{paragraph.split("\n").map((line, n) => <li key={n}><Inline text={line.replace(/^[-*] /, "")} /></li>)}</ul>;
    if (/^\d+\. /.test(paragraph)) return <ol key={i}>{paragraph.split("\n").map((line, n) => <li key={n}><Inline text={line.replace(/^\d+\. /, "")} /></li>)}</ol>;
    if (/^---+$/.test(paragraph.trim())) return <hr key={i} />;
    return <p key={i}><Inline text={paragraph} /></p>;
  })}</Fragment>)}</div>;
}
function EscapedDocument({ path }: { path: string }) {
  const data = useQuery<unknown>({ queryKey: [path], queryFn: async () => { const response = await fetch(path, { credentials: "include" }); if (!response.ok) throw new Error("This reviewed document is unavailable or has expired."); return response.json(); } });
  if (data.isLoading) return <div className="ow-skeleton" aria-label="Loading document" />;
  if (data.isError) return <div className="ow-error" role="alert">{data.error.message}<br /><button className="ow-btn light" onClick={() => data.refetch()}>Try again</button></div>;
  const render = (value: unknown, depth = 0): ReactNode => {
    if (depth > 12) return <p>Additional nested content omitted.</p>;
    if (value === null || typeof value !== "object") return <p>{String(value ?? "")}</p>;
    if (Array.isArray(value)) return value.map((item, i) => <div key={i} className="ow-note">{render(item, depth + 1)}</div>);
    return Object.entries(value).map(([key, item]) => <section key={key}><h3>{key.replace(/[_-]/g, " ")}</h3>{render(item, depth + 1)}</section>);
  };
  return <div className="ow-prose">{render(data.data)}</div>;
}
function Asset({ asset, base }: { asset: WebsiteAsset; base: string }) {
  const url = `${base}/assets/${encodeURIComponent(asset.id)}/file`;
  const expired = asset.expiresAt && Date.parse(asset.expiresAt) <= Date.now();
  const [kind] = asset.mimeType.split("/");
  if (expired) return <div className="ow-note">{asset.title} — this asset has expired and is no longer available.</div>;
  return <figure className="ow-asset">
    {kind === "image" ? <img src={url} alt={asset.title} loading="lazy" /> :
      kind === "video" ? <video controls preload="metadata" src={url} poster={asset.thumbnail ? `${base}/assets/${asset.id}/thumbnail` : undefined} aria-label={asset.title} /> :
      kind === "audio" ? <audio controls preload="metadata" src={url} aria-label={asset.title} /> :
      asset.mimeType.includes("json") || /presentation|flashcard/i.test(asset.mediaType) ? <EscapedDocument path={url} /> :
      <p>This reviewed asset cannot be displayed in the browser.</p>}
    <figcaption>{asset.title}{asset.expiresAt && ` · Available until ${new Date(asset.expiresAt).toLocaleDateString()}`}</figcaption>
    <a className="ow-btn light" href={`${url}?download=1`} download><Download />Download reviewed asset</a>
  </figure>;
}
export function WebsiteGitActivity({ git }: { git?: PublicGitActivity }) {
  if (!git || git.status !== "available") return <section className="ow-note"><h3>Commit activity is not available</h3><p>No reviewed Git snapshot has been published. Private repositories, deployment logs and operational feeds are not connected to this website.</p></section>;
  const end = new Date(`${git.to.slice(0, 10)}T12:00:00Z`);
  const counts = new Map(git.days.map(day => [day.date.slice(0, 10), day.commits]));
  const bins = Array.from({ length: 84 }, (_, i) => { const date = new Date(end); date.setUTCDate(date.getUTCDate() - 83 + i); const label = date.toISOString().slice(0, 10); return { date: label, commits: counts.get(label) }; });
  const max = Math.max(1, ...bins.map(bin => bin.commits ?? 0));
  const colors = ["#eef1f2", "#cbdfe5", "#a7cdd7", "#84bbca", "#61a9bd"];
  return <section className="ow-section">
    <div className="ow-kicker">Reviewed snapshot · source: {git.source}</div><h2>Commit activity</h2>
    <p className="ow-muted">Repository activity is context, not a measure of productivity.</p>
    <div className="ow-stats"><div><strong>{git.totalCommits.toLocaleString()}</strong>commits in snapshot</div><div><strong>{git.activeDays}</strong>active days</div><div><strong>{git.contributors.length}</strong>contributors</div></div>
    <h3>Daily activity · 84 days</h3>
    <div className="ow-heat" role="img" aria-label="84-day commit heatmap. Exact values are available in the daily data below.">{bins.map(bin => <span key={bin.date} title={`${bin.date}: ${bin.commits === undefined ? "unavailable" : `${bin.commits} commits`}`} style={{ background: bin.commits === undefined ? "transparent" : colors[Math.min(4, Math.ceil(bin.commits / max * 4))], border: bin.commits === undefined ? "1px dashed #aac2b6" : undefined }} />)}</div>
    <p className="ow-tag">Less → more commits · dashed = unavailable</p>
    <div className="ow-bars" role="img" aria-label={`Daily commit bars, zero baseline; maximum ${max} commits`}>{bins.map(bin => <span key={bin.date} title={`${bin.date}: ${bin.commits ?? "unavailable"}`} style={{ height: `${(bin.commits ?? 0) / max * 100}%` }} />)}</div>
    <p className="ow-muted">84-day display ending {git.to.slice(0, 10)}. Snapshot period: {git.from.slice(0, 10)} to {git.to.slice(0, 10)}. Captured {new Date(git.generatedAt).toLocaleString()}. {git.incomplete ? "Incomplete snapshot: missing dates are not assumed to be zero." : "Complete snapshot for the stated period."} This is a saved snapshot, not a live feed.</p>
    <h3>Contributor leaderboard</h3><table className="ow-table"><thead><tr><th scope="col">Contributor</th><th scope="col">Commits</th></tr></thead><tbody>{[...git.contributors].sort((a, b) => b.commits - a.commits).map((person, i) => <tr key={`${person.name}-${i}`}><td>{person.name}</td><td>{person.commits.toLocaleString()}</td></tr>)}</tbody></table>
    <details><summary>View accessible daily data</summary><table className="ow-table"><thead><tr><th scope="col">Date</th><th scope="col">Commits</th></tr></thead><tbody>{bins.map(day => <tr key={day.date}><td>{day.date}</td><td>{day.commits ?? "Unavailable"}</td></tr>)}</tbody></table></details>
  </section>;
}
function approvedLink(url: string) { try { const parsed = new URL(url); return parsed.protocol === "https:" && !parsed.username && !parsed.password && !parsed.search && !parsed.hash; } catch { return false; } }
export function WebsiteRenderer({ page, preview = false, embedded = false }: { page: WebsitePage; preview?: boolean; embedded?: boolean }) {
  const base = preview ? `/api/website/manage/${encodeURIComponent(page.id)}` : `/api/website/pages/${encodeURIComponent(page.slug)}`;
  const downloadPreview = () => { const blob = new Blob([page.downloadText], { type: "text/plain;charset=utf-8" }); const url = URL.createObjectURL(blob); const link = document.createElement("a"); link.href = url; link.download = `${page.slug}.txt`; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); };
  return <article className={embedded ? "" : "ow-article"}>
    <WebsiteMetadata title={page.title} description={page.summary} preview={preview} />
    <header className="ow-title"><div className="ow-kicker">{page.placement === "developer" ? "Developer resources" : page.placement === "support" ? "Support knowledge" : "Dot fieldnotes"}{preview ? " · Unpublished preview" : ""}</div><h1>{page.title}</h1><p className="ow-muted">{page.summary}</p><span className="ow-tag">{preview ? "Visitor preview · not public" : `Reviewed edition ${page.revision}`}{page.publishedAt ? ` · ${new Date(page.publishedAt).toLocaleDateString()}` : ""}</span></header>
    <SafeWebsiteMarkdown content={page.content} />
    {page.assets.map(asset => <Asset key={asset.id} asset={asset} base={base} />)}
    {page.placement === "developer" && page.section === "code-deployments" && <><WebsiteGitActivity git={page.git} /><WebsiteGitDetails details={page.gitDetails} /></>}
    {page.links.length > 0 && <section className="ow-section"><h3>Further reading</h3><div className="ow-actions">{page.links.filter(link => approvedLink(link.url)).map((link, index) => <a className="ow-btn light" key={index} href={link.url} target="_blank" rel="noopener noreferrer">{link.label}<ArrowUpRight /></a>)}</div></section>}
    {page.downloadText && <section className="ow-note"><h3>Take it with you</h3><p>A reviewed plain-text version, ready for your reference.</p>{preview ? <button className="ow-btn" onClick={downloadPreview}><Download />Download preview text</button> : <a className="ow-btn" download href={`${base}/download`}><Download />Download text</a>}</section>}
  </article>;
}
