import { useState } from "react";
import { Link, useLocation } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { ArrowRight, ArrowUpRight, BookOpen, Code2, Search, Plus, Pencil, ShieldCheck } from "lucide-react";
import { useWebsitePages, useWebsiteCapabilities, useWebsiteInventory, websiteRequest } from "@/hooks/use-website";
import type { DeveloperSection } from "@/hooks/use-website";
import { WebsiteRenderer, WebsiteMetadata, SafeWebsiteMarkdown, WebsiteGitActivity, WebsiteGitDetails } from "@/components/website-renderer";
import { WebsiteEditor, emptyWebsiteDraft } from "@/components/website-editor";
import { WebsiteGlobe } from "@/components/website-globe";
import type { WebsiteDraft, WebsitePage, WebsiteRecord, WebsiteInventoryEntry } from "@shared/public-website";
import { websiteLandingDraft, websiteLandingFields } from "@shared/website-builtins";
import "@/styles/website.css";

function QueryError({ error, retry }: { error: Error; retry: () => unknown }) {
  return <div className="ow-error" role="alert"><strong>We couldn't load this content.</strong><p>{error.message}</p><button className="ow-btn light" onClick={retry}>Try again</button></div>;
}
type EmptyState = { title: string; summary: string; label: string; url: string };
const defaultEmptyState: EmptyState = { title: "A little room for what’s next.", summary: "New perspectives are on their way. Only reviewed, published content appears here.", label: "Explore the developer guide", url: "/website/developers/quickstart" };
function PageRows({ pages, empty, emptyState = defaultEmptyState }: { pages: WebsitePage[]; empty?: string; emptyState?: EmptyState }) {
  if (!pages.length) return <div className="ow-note"><BookOpen size={22} /><h3 className="ow-preline">{emptyState.title}</h3><p className="ow-preline">{empty ? `${empty} Only reviewed, published content appears here.` : emptyState.summary}</p>{emptyState.label && <Link className="ow-btn light" href={emptyState.url}>{emptyState.label}<ArrowRight /></Link>}</div>;
  return <div className="ow-list">{pages.map(page => <Link key={page.id} href={`/website/articles/${page.slug}`} className="ow-row"><span className="ow-tag">{page.placement === "support" ? "Support guide" : page.placement === "developer" ? "Developer" : "Fieldnotes"}</span><div><h3>{page.title}</h3><p className="ow-muted">{page.summary}</p></div><ArrowUpRight size={21} /></Link>)}</div>;
}
function landingValue(page: WebsitePage | undefined, key: string, builtin = page?.builtinKey ?? "home") {
  const definition = websiteLandingFields[builtin]?.find(field => field.key === key);
  return page?.pageFields?.[key] ?? definition?.value ?? "";
}
function landingPage(key: "home" | "knowledge" | "support"): WebsitePage {
  return { ...websiteLandingDraft(key), id: `builtin-${key}`, revision: 0, assets: [], builtinKey: key };
}
function LandingExtras({ page, preview = false }: { page?: WebsitePage; preview?: boolean }) {
  if (!page || (!page.content && !page.assets.length && !page.links.length && !page.downloadText)) return null;
  return <section className="ow-section ow-landing-extra"><WebsiteRenderer page={page} embedded preview={preview} /></section>;
}
function Homepage({ pages, page, preview = false }: { pages: WebsitePage[]; page?: WebsitePage; preview?: boolean }) {
  const title = page?.title ?? "A world more\nconnected.";
  const summary = page?.summary ?? "Understand the network. Explore the possibilities. Find the knowledge to build what comes next.";
  return <>
    <section className="ow-hero"><div><div className="ow-kicker">{landingValue(page, "kicker")}</div><h1 className="ow-preline">{title}<br /><span style={{ color: "var(--teal)" }} className="ow-preline">{landingValue(page, "accentTitle")}</span></h1><p>{summary}</p><div className="ow-actions"><Link className="ow-btn" href={landingValue(page, "primaryUrl")}>{landingValue(page, "primaryLabel")}<ArrowRight /></Link><Link className="ow-btn light" href={landingValue(page, "secondaryUrl")}>{landingValue(page, "secondaryLabel")}<ArrowUpRight /></Link></div></div><div className="ow-orbit" role="img" aria-label="An interconnected globe illustration"><div className="ow-orbit-core"><WebsiteGlobe style={{ width: "78%", height: "78%" }} /></div><span className="ow-orbit-dot" /><span className="ow-orbit-label ow-preline">{landingValue(page, "orbitLabel")}</span></div></section>
    <div className="ow-strip"><span>{landingValue(page, "stripOne")}</span><span>{landingValue(page, "stripTwo")}</span><span>{landingValue(page, "stripThree")}</span></div>
    <section className="ow-section"><div className="ow-section-head"><div><div className="ow-kicker">{landingValue(page, "pathsKicker")}</div><h2 className="ow-preline">{landingValue(page, "pathsTitle")}</h2></div><p className="ow-muted" style={{ maxWidth: 300, fontSize: 14 }}>{landingValue(page, "pathsSummary")}</p></div><div className="ow-paths"><Link className="ow-path" href={landingValue(page, "builderUrl")}><span className="ow-number">{landingValue(page, "builderKicker")}</span><Code2 /><h3 className="ow-preline">{landingValue(page, "builderTitle")}</h3><p>{landingValue(page, "builderSummary")}</p><span className="ow-tag">{landingValue(page, "builderLabel")}</span></Link><Link className="ow-path" href={landingValue(page, "supportUrl")}><span className="ow-number">{landingValue(page, "supportKicker")}</span><BookOpen /><h3 className="ow-preline">{landingValue(page, "supportTitle")}</h3><p>{landingValue(page, "supportSummary")}</p><span className="ow-tag">{landingValue(page, "supportLabel")}</span></Link></div></section>
    <LandingExtras page={page} preview={preview} />
    {pages.filter(item => item.placement === "home" && !["home", "knowledge", "support"].includes(item.builtinKey ?? "")).map(item => <section className="ow-section" key={item.id}><WebsiteRenderer page={item} embedded preview={preview} /></section>)}
    <section className="ow-section" style={{ paddingTop: 0 }}><div className="ow-section-head"><div><div className="ow-kicker">{landingValue(page, "articlesKicker")}</div><h2>{landingValue(page, "articlesTitle")}</h2></div><Link className="ow-btn light" href={landingValue(page, "articlesUrl")}>{landingValue(page, "articlesLabel")}<ArrowRight /></Link></div><PageRows pages={pages.filter(item => item.placement === "article" && item.builtinKey !== "knowledge").slice(0, 4)} emptyState={{ title: landingValue(page, "articlesEmptyTitle"), summary: landingValue(page, "articlesEmptySummary"), label: landingValue(page, "articlesEmptyLabel"), url: landingValue(page, "articlesEmptyUrl") }} /></section>
    <section className="ow-section"><div className="ow-kicker">{landingValue(page, "boundaryKicker")}</div><div className="ow-paths" style={{ border: 0 }}><div className="ow-path" style={{ paddingLeft: 0, background: "transparent" }}><h2 className="ow-preline">{landingValue(page, "boundaryTitle")}</h2></div><div className="ow-path" style={{ background: "transparent", border: 0 }}><ShieldCheck /><h3 className="ow-preline">{landingValue(page, "boundarySubtitle")}</h3><p>{landingValue(page, "boundarySummary")}</p><Link className="ow-tag" href={landingValue(page, "boundaryUrl")}>{landingValue(page, "boundaryLabel")}</Link></div></div></section>
    <section className="ow-band"><div><h2>{landingValue(page, "ctaTitle")}</h2><p>{landingValue(page, "ctaSummary")}</p></div><Link className="ow-btn acid" href={landingValue(page, "ctaUrl")}>{landingValue(page, "ctaLabel")}<ArrowRight /></Link></section>
  </>;
}
function ArticleDetail({ page, loading, error, retry }: { page?: WebsitePage; loading: boolean; error?: Error; retry: () => unknown }) {
  return loading ? <div className="ow-skeleton" /> : error ? <QueryError error={error} retry={retry} /> : page ? <><div style={{ paddingTop: 30 }}><Link className="ow-tag" href="/website/articles">← Back to the knowledge network</Link></div><WebsiteRenderer page={page} /></> : null;
}
function ProtectedDeveloperAccess({ section }: { section: DeveloperSection }) {
  let accessPath: string | undefined;
  try {
    const decoded = decodeURIComponent(section.accessPath);
    if (/^\/(?!\/)[^\s\\]*$/.test(section.accessPath) && /^\/(?!\/)[^\s\\]*$/.test(decoded)) accessPath = section.accessPath;
  } catch { /* Invalid access paths must not become navigation targets. */ }
  return <div className="ow-note"><strong>Protected workspace · access required</strong><p>Public guidance does not include live keys, tests, audit logs or deployments. Sign in to request this section's authorized workspace; your existing permissions still apply.</p>{accessPath ? <Link className="ow-btn light" href={`/sign-in?returnTo=${encodeURIComponent(accessPath)}`}>Open {section.title} · access required<ArrowUpRight /></Link> : <p>The protected destination is unavailable. Contact your workspace administrator.</p>}</div>;
}
function Developers({ section, pages, onCreate, previewPage, preview = false }: { section: string; pages: WebsitePage[]; onCreate?: () => void; previewPage?: WebsitePage; preview?: boolean }) {
  const query = useQuery<DeveloperSection[]>({ queryKey: ["/api/website/developer-sections"], queryFn: () => websiteRequest("/developer-sections") });
  if (query.isLoading) return <div className="ow-skeleton" />;
  if (query.isError) return <QueryError error={query.error} retry={() => query.refetch()} />;
  const current = query.data?.find(item => item.slug === section);
  const override = previewPage ?? pages.find(page => page.placement === "developer" && page.section === section);
  return <div className="ow-docs">
    <aside className="ow-side" aria-label="Developer sections">{query.data?.map((item, index) => <Link key={item.slug} href={`/website/developers/${item.slug}`} aria-current={item.slug === section ? "page" : undefined}><span className="ow-tag">{String(index + 1).padStart(2, "0")}</span> {item.title}</Link>)}</aside>
    <div>{override ? <WebsiteRenderer page={override} embedded preview={preview} /> : current ? <>
      <WebsiteMetadata title={current.title} description={current.summary} />
      <div className="ow-kicker">Developer field guide</div>
      <header className="ow-title" style={{ paddingTop: 8 }}><h1>{current.title}</h1><p className="ow-muted">{current.summary}</p></header>
      <SafeWebsiteMarkdown content={current.content} />
      {section === "code-deployments" && <><WebsiteGitActivity /><WebsiteGitDetails /></>}
      {onCreate && <button className="ow-btn light" onClick={onCreate}>Edit this guide<Pencil size={14} /></button>}
    </> : <div className="ow-note"><h2>That chapter isn't here.</h2><p>Choose a section from the developer guide.</p><Link className="ow-btn" href="/website/developers/about">Back to the guide</Link></div>}
    {current && <ProtectedDeveloperAccess section={current} />}
    </div>
  </div>;
}
function LandingDirectory({ kind, page, pages, search, setSearch, preview = false }: { kind: "knowledge" | "support"; page: WebsitePage; pages: WebsitePage[]; search: string; setSearch: (value: string) => void; preview?: boolean }) {
  const entries = pages.filter(item => item.builtinKey !== "home" && item.builtinKey !== "knowledge" && item.builtinKey !== "support" && item.placement === (kind === "support" ? "support" : "article") && `${item.title} ${item.summary}`.toLowerCase().includes(search.toLowerCase()));
  return <section className="ow-section ow-landing-directory"><header className="ow-title" style={{ paddingTop: 0 }}><div className="ow-kicker">{landingValue(page, "kicker", kind)}</div><h1 className="ow-preline">{page.title}</h1><p className="ow-muted">{page.summary}</p></header><LandingExtras page={page} preview={preview} /><label htmlFor="ow-search" className="ow-kicker"><Search size={14} />{landingValue(page, "searchLabel", kind)}</label><input id="ow-search" className="ow-search" placeholder={landingValue(page, "searchPlaceholder", kind)} value={search} onChange={event => setSearch(event.target.value)} /><PageRows pages={entries} empty={search ? "No published pages match that search. Try a broader phrase." : kind === "support" ? "Public support guides will appear here once reviewed." : undefined} />
    {kind === "support" && <div className="ow-band" style={{ marginTop: 55 }}><div><h2>{landingValue(page, "ctaTitle", kind)}</h2><p>{landingValue(page, "ctaSummary", kind)}</p></div><Link className="ow-btn acid" href="/sign-in?returnTo=%2Fsupport">{landingValue(page, "ctaLabel", kind)}<ArrowRight /></Link></div>}
  </section>;
}
function Management({ onEdit, onCreate }: { onEdit: (record: WebsiteRecord) => void; onCreate: () => void }) {
  const records = useQuery<WebsiteRecord[]>({ queryKey: ["/api/website/manage"], queryFn: () => websiteRequest("/manage") });
  const inventory = useWebsiteInventory();
  const [filter, setFilter] = useState("");
  const [sourceKind, setSourceKind] = useState<"cms" | "help">("cms");
  const [sourceId, setSourceId] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const visible = (inventory.data ?? []).filter(entry => `${entry.title} ${entry.publicPath} ${entry.record?.draft.slug ?? ""}`.toLowerCase().includes(filter.toLowerCase()));
  const editEntry = async (entry: WebsiteInventoryEntry) => {
    if (entry.builtinKey) {
      setPending(true); setError("");
      try { const record = await websiteRequest<WebsiteRecord>(`/builtins/${encodeURIComponent(entry.builtinKey)}/edit`, "POST"); onEdit(record); inventory.refetch(); records.refetch(); }
      catch (cause) { setError(cause instanceof Error ? cause.message : "This built-in page could not be prepared for editing."); }
      finally { setPending(false); }
    } else if (entry.record) onEdit(entry.record);
  };
  const previewHref = (entry: WebsiteInventoryEntry) => entry.record ? `/website/preview/${entry.record.id}` : entry.builtinKey ? `/website/preview/builtin-${entry.builtinKey}` : entry.publicPath;
  return <section className="ow-section"><WebsiteMetadata title="Public Website · Editorial workspace" description="Manage reviewed public website content." preview /><div className="ow-section-head"><div><div className="ow-kicker">Editorial workspace</div><h1 style={{ fontSize: 58 }}>The public edition.</h1><p className="ow-muted">Draft privately. Review carefully. Publish deliberately.</p></div><button className="ow-btn" onClick={onCreate}><Plus />New page</button></div><label htmlFor="ow-manage-search" className="ow-tag">Find a page</label><input id="ow-manage-search" className="ow-search" placeholder="Search title or public URL…" value={filter} onChange={event => setFilter(event.target.value)} />
    <p className="ow-note">To edit the tagline beside the Dot logo or the footer on every page, open <strong>Built-in · home → Edit</strong> and change the <strong>Site-wide header tagline</strong> or <strong>Site-wide footer</strong> fields. Save and preview privately, then review and publish the homepage revision to apply it site-wide.</p>
    <p className="ow-note">The homepage articles section (heading, “All articles” link and the box shown while no article is published) is also edited in <strong>Built-in · home → Edit</strong>. To list a real article there, choose <strong>New page</strong>, set its placement to <strong>Article</strong>, then review and publish it.</p>
    {pending && <div className="ow-note" role="status">Preparing the selected page for editing…</div>}{error && <div className="ow-error" role="alert">{error}</div>}
    {inventory.isLoading ? <div className="ow-skeleton" aria-label="Loading website inventory" /> : inventory.isError ? <QueryError error={inventory.error} retry={() => inventory.refetch()} /> : !visible.length ? <div className="ow-note"><h3>{inventory.data?.length ? "No pages match this search." : "Your public edition starts with a draft."}</h3><p>{inventory.data?.length ? "Try another title or public URL." : "Create a page, or safely import a CMS or help article below. Nothing is published automatically."}</p>{!inventory.data?.length && <button className="ow-btn" onClick={onCreate}>Create your first page<Plus /></button>}</div> : visible.map(entry => {
      const record = entry.record;
      return <div className="ow-manager-row" key={entry.key}><div className="ow-manager-info"><div className="ow-actions ow-manager-tags">{entry.builtinKey && <span className="ow-tag">Built-in · {entry.builtinKey}</span>}<span className="ow-tag">{record?.liveRevision ? `Live revision ${record.liveRevision} · Draft v${record.version}` : record ? entry.builtinKey ? "Draft only · built-in default public" : "Draft · not public" : "Built-in default"}</span></div><h3>{entry.title}</h3><small className="ow-muted">{entry.publicPath}{record ? ` · Draft v${record.version} · Updated ${new Date(record.updatedAt).toLocaleDateString()}` : " · No editorial override"}</small></div><div className="ow-actions ow-manager-controls">{entry.builtinKey || record?.liveRevision ? <Link className="ow-btn light" href={entry.publicPath}>View</Link> : <button className="ow-btn light" disabled title="Publish a reviewed revision before viewing it publicly">Not public</button>}<Link className="ow-btn light" href={previewHref(entry)}>Preview</Link><button className="ow-btn" disabled={pending || (!entry.record && !entry.builtinKey)} onClick={() => void editEntry(entry)}>Edit<Pencil /></button></div></div>;
    })}
    <section className="ow-note" style={{ marginTop: 45 }}><h3>Bring a source into review.</h3><p>Imports create a website draft, not a public page. Prohibited or sensitive sources are rejected by the server.</p><form onSubmit={async event => { event.preventDefault(); setPending(true); setError(""); try { const record = await websiteRequest<WebsiteRecord>("/import", "POST", { sourceKind, sourceId }); records.refetch(); inventory.refetch(); onEdit(record); } catch (error) { setError(error instanceof Error ? error.message : "Import failed"); } finally { setPending(false); } }}><div className="ow-actions"><label>Source <select aria-label="Source type" value={sourceKind} onChange={event => setSourceKind(event.target.value as "cms" | "help")}><option value="cms">CMS article</option><option value="help">Help article</option></select></label><label>Source ID <input required aria-label="Source ID" value={sourceId} onChange={event => setSourceId(event.target.value)} style={{ border: "1px solid var(--line)", padding: "10px", background: "var(--paper)" }} /></label><button className="ow-btn" disabled={pending}>{pending ? "Importing…" : "Import as draft"}</button></div></form>{error && <div className="ow-error" role="alert">{error}</div>}</section>
  </section>;
}
export default function Website() {
  const [location] = useLocation();
  const parts = location.split("/").filter(Boolean);
  const route = parts[0] === "website" ? parts[1] ?? "home" : "home";
  const slug = parts[2] ?? "";
  const pages = useWebsitePages();
  const capabilities = useWebsiteCapabilities();
  const canManage = !!capabilities.data?.canManage;
  const inventory = useWebsiteInventory(canManage);
  const isBuiltinPreview = route === "preview" && slug.startsWith("builtin-");
  const previewKey = isBuiltinPreview ? slug.slice("builtin-".length) : "";
  const preview = useQuery<WebsitePage>({ queryKey: [isBuiltinPreview ? `/api/website/builtins/${previewKey}/preview` : `/api/website/manage/${slug}/preview`], queryFn: () => isBuiltinPreview ? websiteRequest(`/builtins/${encodeURIComponent(previewKey)}/preview`) : websiteRequest(`/manage/${encodeURIComponent(slug)}/preview`), enabled: route === "preview" && !!slug && canManage });
  const detail = useQuery<WebsitePage>({ queryKey: [`/api/website/pages/${slug}`], queryFn: () => websiteRequest(`/pages/${encodeURIComponent(slug)}`), enabled: route === "articles" && !!slug });
  const [editor, setEditor] = useState<{ id?: string; initial?: Partial<WebsiteDraft> } | null>(null);
  const [visitorPreviewId, setVisitorPreviewId] = useState<string | null>(null);
  const [preparingEditor, setPreparingEditor] = useState(false);
  const [editorError, setEditorError] = useState("");
  const visitorMode = route === "preview" && visitorPreviewId === slug;
  const [search, setSearch] = useState("");
  const landingKey = route === "home" ? "home" : route === "articles" && !slug ? "knowledge" : route === "support" ? "support" : "";
  const landingPublished = landingKey ? pages.data?.find(page => page.builtinKey === landingKey) : undefined;
  const landing = landingKey ? landingPublished ?? landingPage(landingKey) : undefined;
  const current = route === "preview" ? preview.data : route === "articles" && slug ? detail.data : landing ?? (route === "developers" ? pages.data?.find(page => page.placement === "developer" && page.section === (slug || "about")) : undefined);
  const initial: Partial<WebsiteDraft> = route === "developers" ? { placement: "developer", section: (slug || "about") as WebsiteDraft["section"] } : route === "home" ? { placement: "home" } : route === "support" ? { placement: "support" } : { placement: "article" };
  const nav = [["Knowledge", "/website/articles", "articles"], ["Developers", "/website/developers", "developers"], ["Support", "/website/support", "support"]];
  const isRestricted = route === "manage" || route === "preview";
  const published = pages.data ?? [];
  // Only a homepage preview may override the shared header with private copy.
  const headerPage = route === "preview" && preview.data?.builtinKey === "home"
    ? preview.data : published.find(page => page.builtinKey === "home");
  const headerTagline = landingValue(headerPage, "headerTagline", "home");
  const editCurrent = async () => {
    setEditorError("");
    const builtinKey = current?.builtinKey ?? (landingKey || (route === "developers" ? `developer-${slug || "about"}` : ""));
    if (builtinKey && (builtinKey.startsWith("developer-") || Object.prototype.hasOwnProperty.call(websiteLandingFields, builtinKey))) {
      setPreparingEditor(true);
      try {
        const record = await websiteRequest<WebsiteRecord>(`/builtins/${encodeURIComponent(builtinKey)}/edit`, "POST");
        setEditor({ id: record.id });
        inventory.refetch();
      } catch (cause) { setEditorError(cause instanceof Error ? cause.message : "This built-in page could not be prepared for editing."); }
      finally { setPreparingEditor(false); }
    } else if (current) setEditor({ id: current.id });
    else setEditor({ initial });
  };
  const previewContent = preview.data;
  const previewIsLanding = !!previewContent && ["home", "knowledge", "support"].includes(previewContent.builtinKey ?? "");
  const previewIsDeveloper = !!previewContent && previewContent.placement === "developer";
  const previewSection = previewContent?.section ?? previewContent?.builtinKey?.replace(/^developer-/, "") ?? "about";
  return <div className="ow"><a className="ow-skip" href="#website-content">Skip to content</a>
    {!current && <WebsiteMetadata title={route === "support" ? "Support knowledge" : route === "articles" ? "Knowledge & perspectives" : "A world more connected"} description="A welcoming place to understand Dot, explore telecom and start building. Public knowledge, thoughtfully reviewed." preview={isRestricted} />}
    {canManage && <div className="ow-toolbar" aria-label={route === "preview" ? "Unpublished preview notice" : "Editorial controls"}>
      <span>{route === "preview" ? "UNPUBLISHED DRAFT · Not public · Preview only" : "PUBLIC WEBSITE · Editorial controls"}{current?.revision ? ` · Revision ${current.revision}` : ""}</span>
      <div className="ow-actions">
        {route === "preview" && <button className="ow-btn light" aria-pressed={visitorMode} onClick={() => { setVisitorPreviewId(visitorMode ? null : slug); setEditor(null); }}>{visitorMode ? "Exit visitor mode · show editorial controls" : "Visitor mode · hide editorial controls"}</button>}
        {!visitorMode && <><Link href="/website/manage">Manage website</Link>{route !== "manage" && <button className="ow-btn light" disabled={preparingEditor} onClick={() => void editCurrent()}>{preparingEditor ? "Preparing…" : current || landingKey || route === "developers" ? "Edit current page" : "Create page here"}<Pencil /></button>}</>}
      </div>
    </div>}
    {editorError && canManage && <div className="ow-wrap"><div className="ow-error" role="alert">{editorError}<button className="ow-btn light" onClick={() => setEditorError("")}>Dismiss</button></div></div>}
    <div className="ow-wrap"><header className="ow-header"><Link href="/website" className="ow-logo" aria-label="Dot knowledge homepage"><img src="/logo.svg" alt="Dot" width={643} height={200} /><span className="ow-header-tagline ow-preline">{headerTagline}</span></Link><nav className="ow-nav" aria-label="Public website">{nav.map(([label, href, key]) => <Link key={href} href={href} aria-current={route === key ? "page" : undefined}>{label}</Link>)}<Link href="/sign-in" className="ow-btn light">Workspace<ArrowUpRight /></Link></nav></header>
    <main id="website-content">
      {isRestricted && !canManage ? capabilities.isLoading ? <div className="ow-skeleton" /> : <section className="ow-section"><h1 style={{ fontSize: 48 }}>An editorial space.</h1><p>Website management and unpublished previews are reserved for authorized global administrators and owners.</p><Link className="ow-btn" href={`/sign-in?returnTo=${encodeURIComponent(location)}`}>Sign in to continue<ArrowRight /></Link></section> :
      route === "manage" ? <Management onEdit={record => setEditor({ id: record.id })} onCreate={() => setEditor({ initial: emptyWebsiteDraft })} /> :
      route === "preview" ? preview.isLoading ? <div className="ow-skeleton" /> : preview.isError ? <QueryError error={preview.error} retry={() => preview.refetch()} /> : previewContent ? previewIsLanding && pages.isLoading ? <div className="ow-skeleton" /> : previewIsLanding && pages.isError ? <QueryError error={pages.error} retry={() => pages.refetch()} /> : previewIsLanding ? <><WebsiteMetadata title={previewContent.title} description={previewContent.summary} preview /><div className="ow-preview-context">Preview of the full {previewContent.builtinKey} landing page · published lists remain live</div>{previewContent.builtinKey === "home" ? <Homepage pages={published} page={previewContent} preview /> : <LandingDirectory kind={previewContent.builtinKey as "knowledge" | "support"} page={previewContent} pages={published} search={search} setSearch={setSearch} preview />}</> : previewIsDeveloper ? <Developers section={previewSection} pages={published} previewPage={previewContent} preview onCreate={undefined} /> : <WebsiteRenderer page={previewContent} preview /> : <div className="ow-note">No preview is available.</div> :
      route === "articles" && slug ? <ArticleDetail key={slug} page={detail.data} loading={detail.isLoading} error={detail.isError ? detail.error : undefined} retry={() => detail.refetch()} /> :
      pages.isLoading ? <><div className="ow-skeleton" /><div className="ow-skeleton" /></> :
      pages.isError ? <QueryError error={pages.error} retry={() => pages.refetch()} /> :
      route === "home" ? <><WebsiteMetadata title={landing?.title ?? "A world more connected"} description={landing?.summary ?? ""} /><Homepage pages={published} page={landing} /></> :
      route === "developers" ? <Developers section={slug || "about"} pages={published} onCreate={canManage ? () => void editCurrent() : undefined} /> :
      route === "articles" || route === "support" ? <><WebsiteMetadata title={landing?.title ?? ""} description={landing?.summary ?? ""} /><LandingDirectory kind={route === "support" ? "support" : "knowledge"} page={landing ?? landingPage(route === "support" ? "support" : "knowledge")} pages={published} search={search} setSearch={setSearch} /></> :
      <section className="ow-section"><h1 style={{ fontSize: 50 }}>Let's reconnect.</h1><p>This page isn't part of the public knowledge network.</p><Link className="ow-btn" href="/website">Return home<ArrowRight /></Link></section>}
    </main><footer className="ow-footer"><span className="ow-preline">{landingValue(headerPage, "footerText", "home")}</span><div>{landingValue(headerPage, "footerLinkOneLabel", "home") && <Link href={landingValue(headerPage, "footerLinkOneUrl", "home")}>{landingValue(headerPage, "footerLinkOneLabel", "home")}</Link>}{landingValue(headerPage, "footerLinkTwoLabel", "home") && <Link href={landingValue(headerPage, "footerLinkTwoUrl", "home")}>{landingValue(headerPage, "footerLinkTwoLabel", "home")}</Link>}<span>{landingValue(headerPage, "footerNote", "home")}</span></div></footer></div>
    {canManage && editor && !visitorMode && <WebsiteEditor key={editor.id ?? `new-${location}`} id={editor.id} initial={editor.initial} onClose={() => setEditor(null)} />}
  </div>;
}
