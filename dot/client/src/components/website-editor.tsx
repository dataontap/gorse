import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useLocation } from "wouter";
import { X, ArrowUpRight, Save, Eye, Plus } from "lucide-react";
import CmsAiAssistant from "@/components/cms-ai-assistant";
import { WebsiteGitActivity, websiteGitReviewFields } from "@/components/website-renderer";
import { useWebsiteAssets, useWebsiteCapabilities, useWebsiteRecord, websiteRequest } from "@/hooks/use-website";
import { websiteDraftSchema, websiteSections } from "@shared/public-website";
import type { WebsiteDraft, WebsiteRecord } from "@shared/public-website";
import { websiteLandingFields } from "@shared/website-builtins";

export const emptyWebsiteDraft: WebsiteDraft = { slug: "", title: "", summary: "", content: "", placement: "article", assetIds: [], links: [], downloadText: "" };

export function WebsiteImportButton({ sourceKind, sourceId }: { sourceKind: "cms" | "help"; sourceId: string }) {
  const { data } = useWebsiteCapabilities();
  const [, navigate] = useLocation();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  if (!data?.canManage) return null;
  return <span className="inline-flex flex-col items-start gap-1"><button type="button" className="inline-flex items-center gap-1 rounded border px-2 py-1 text-xs font-medium" disabled={pending} onClick={async () => {
    setPending(true); setError("");
    try { const record = await websiteRequest<WebsiteRecord>("/import", "POST", { sourceKind, sourceId }); navigate(`/website/preview/${record.id}`); }
    catch (error) { setError(error instanceof Error ? error.message : "This source could not be imported."); }
    finally { setPending(false); }
  }}><Eye size={13} />{pending ? "Preparing preview…" : "Preview Website"}</button>{error && <span className="max-w-xs text-xs text-red-700" role="alert">{error}</span>}</span>;
}

export function WebsiteEditor({ id, initial, onClose }: { id?: string; initial?: Partial<WebsiteDraft>; onClose: () => void }) {
  const client = useQueryClient();
  const [recordId, setRecordId] = useState(id);
  const recordQuery = useWebsiteRecord(recordId);
  const assets = useWebsiteAssets(true);
  const [record, setRecord] = useState<WebsiteRecord>();
  const [draft, setDraft] = useState<WebsiteDraft>({ ...emptyWebsiteDraft, ...initial });
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [review, setReview] = useState(false);
  const [reviewed, setReviewed] = useState<string[]>([]);
  const initialized = useRef<string>();
  const audit = useQuery<unknown[]>({ queryKey: [`/api/website/manage/${recordId}/audit`], queryFn: () => websiteRequest(`/manage/${recordId}/audit`), enabled: !!recordId });
  useEffect(() => { if (recordQuery.data && initialized.current !== recordQuery.data.id) { initialized.current = recordQuery.data.id; setRecord(recordQuery.data); setDraft(recordQuery.data.draft); } }, [recordQuery.data]);
  const dirty = !record || JSON.stringify(record.draft) !== JSON.stringify(draft);
  useEffect(() => { if (!dirty) return; const prevent = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; }; window.addEventListener("beforeunload", prevent); return () => window.removeEventListener("beforeunload", prevent); }, [dirty]);
  const close = () => { if (!dirty || window.confirm("Discard unsaved draft changes?")) onClose(); };
  useEffect(() => { const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") { if (!dirty || window.confirm("Discard unsaved draft changes?")) onClose(); } }; document.addEventListener("keydown", onKey); return () => document.removeEventListener("keydown", onKey); }, [dirty, onClose]);
  const update = <K extends keyof WebsiteDraft>(key: K, value: WebsiteDraft[K]) => { setDraft(old => ({ ...old, [key]: value })); setReview(false); setNotice(""); };
  const accept = (next: WebsiteRecord) => { setRecord(next); setRecordId(next.id); setDraft(next.draft); initialized.current = next.id; client.setQueryData([`/api/website/manage/${next.id}`], next); client.invalidateQueries({ queryKey: ["/api/website/manage"] }); client.invalidateQueries({ queryKey: ["/api/website/inventory"] }); client.invalidateQueries({ queryKey: [`/api/website/manage/${next.id}/audit`] }); };
  const action = async (type: "save" | "publish" | "withdraw" | "git-capture") => {
    setError(""); setNotice(""); setBusy(true);
    try {
      let next: WebsiteRecord;
      if (type === "save") { const parsed = websiteDraftSchema.safeParse(draft); if (!parsed.success) throw new Error(parsed.error.issues.map(issue => `${issue.path.join(".")}: ${issue.message}`).join(" · ")); next = await websiteRequest(record ? `/manage/${record.id}` : "/manage", record ? "PUT" : "POST", { draft: parsed.data, ...(record ? { version: record.version } : {}) }); }
      else { if (!record) throw new Error("Save a draft first."); next = await websiteRequest(`/manage/${record.id}/${type}`, "POST", { version: record.version, ...(type === "publish" ? { confirm: true } : {}) }); }
      accept(next); setReview(false); setReviewed([]);
      setNotice(type === "save" ? "Draft saved. The live website has not changed." : type === "publish" ? "Reviewed revision published." : type === "withdraw" ? "Page withdrawn from the public website." : "Git snapshot captured in draft. Review it before publishing.");
      if (type === "publish" || type === "withdraw") { client.invalidateQueries({ queryKey: ["/api/website/pages"] }); client.invalidateQueries({ predicate: q => String(q.queryKey[0]).startsWith("/api/website/pages/") }); client.invalidateQueries({ queryKey: ["/api/website/inventory"] }); client.invalidateQueries({ queryKey: ["/api/website/manage"] }); }
       client.invalidateQueries({ queryKey: [`/api/website/manage/${next.id}/preview`] });
       client.invalidateQueries({ predicate: q => String(q.queryKey[0]).includes("/api/website/builtins/") && String(q.queryKey[0]).endsWith("/preview") });
    } catch (error) { setError(error instanceof Error ? error.message : "The update failed. Your edits are still here."); }
    finally { setBusy(false); }
  };
  const isCodeDeployments = draft.placement === "developer" && draft.section === "code-deployments";
  const builtinKey = record?.builtinKey;
  const landingFields = builtinKey ? websiteLandingFields[builtinKey] : undefined;
  const lockedBuiltin = !!builtinKey;
  const lockedLanding = !!landingFields;
  const checklist = [
    "All text is appropriate for anonymous visitors",
    "Every attached asset and expiry is reviewed",
    ...draft.assetIds.map(id => `Attachment media and thumbnail reviewed: ${assets.data?.find(asset => asset.id === id)?.title ?? "Unavailable asset"} (${id})`),
    "All outgoing links and download text are reviewed",
    ...(isCodeDeployments ? [
      "Git snapshot, heatmap, daily bars and contributor leaderboard are reviewed in the editor or visitor preview",
      ...websiteGitReviewFields.map(field => `${field.label}: individually reviewed for public release (including intentional absence)`),
      "Release notes / inferred events do not claim verified production deployment or success",
    ] : []),
  ];
  const expired = assets.data?.filter(asset => draft.assetIds.includes(asset.id) && asset.expiresAt && Date.parse(asset.expiresAt) <= Date.now()) ?? [];
  return <><div className="ow-editor-backdrop" onClick={close} /><aside className="ow-editor" role="dialog" aria-modal="true" aria-labelledby="ow-editor-title" ref={element => { if (element && !element.contains(document.activeElement)) element.focus(); }} tabIndex={-1} onKeyDown={event => { if (event.key !== "Tab") return; const nodes = event.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled), a[href], input:not(:disabled), textarea, select'); const first = nodes[0]; const last = nodes[nodes.length - 1]; if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); } else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); } }}>
    <div className="ow-editor-head"><div><div className="ow-kicker">Editorial workspace</div><h2 id="ow-editor-title">{record ? "Edit this page" : "A new connection"}</h2></div><button aria-label="Close editor" onClick={close}><X /></button></div>
    <p className="ow-muted">Editing in place. Visitor content changes only after an explicit publish.</p>
    <div className="ow-note"><strong>{record?.liveRevision ? `Live revision ${record.liveRevision}` : "Not published"}</strong> · {record ? `Draft version ${record.version}` : "New draft"}{dirty ? " · Unsaved changes" : " · Saved"}<br /><small>Current location: {window.location.pathname}</small></div>
    {recordQuery.isLoading && recordId ? <div className="ow-skeleton" /> : recordQuery.isError && !record ? <div className="ow-error" role="alert">{recordQuery.error.message}<button className="ow-btn light" onClick={() => recordQuery.refetch()}>Retry</button></div> : <>
      {error && <div className="ow-error" role="alert">{error}<p>For version conflicts, copy your edits before reloading the latest draft.</p><button className="ow-btn light" onClick={async () => { if (!window.confirm("Replace your local changes with the latest saved draft?")) return; const result = await recordQuery.refetch(); if (result.data) { accept(result.data); setError(""); } }}>Reload latest draft</button></div>}
      {notice && <div className="ow-note" role="status">{notice}</div>}
      <label htmlFor="ow-title">Page title</label>{lockedLanding ? <textarea autoFocus id="ow-title" rows={2} maxLength={200} value={draft.title} onChange={event => update("title", event.target.value)} /> : <input autoFocus id="ow-title" maxLength={200} value={draft.title} onChange={event => update("title", event.target.value)} />}
      <label htmlFor="ow-slug">Public slug</label><input id="ow-slug" value={draft.slug} readOnly={lockedBuiltin || lockedLanding} onChange={event => update("slug", event.target.value)} /><small>{lockedLanding ? "This landing page uses a permanent public route." : lockedBuiltin ? "This built-in section keeps its established public address." : "Lowercase words separated by hyphens. Changing a live slug changes its public address."}</small>
      <label htmlFor="ow-summary">Summary & search description</label><textarea id="ow-summary" maxLength={500} value={draft.summary} onChange={event => update("summary", event.target.value)} />
      <label htmlFor="ow-placement">Website placement</label><select id="ow-placement" disabled={lockedBuiltin || lockedLanding} value={draft.placement} onChange={event => { setReview(false); setNotice(""); setDraft(old => ({ ...old, placement: event.target.value as WebsiteDraft["placement"], section: event.target.value === "developer" ? old.section ?? "about" : undefined })); }}>{["article", "support", "developer", "home"].map(value => <option key={value}>{value}</option>)}</select>
      {draft.placement === "developer" && <><label htmlFor="ow-section">Developer section</label><select id="ow-section" disabled={lockedBuiltin || lockedLanding} value={draft.section ?? "about"} onChange={event => update("section", event.target.value as WebsiteDraft["section"])}>{websiteSections.map(section => <option key={section} value={section}>{section}</option>)}</select></>}
      {landingFields && <section className="ow-landing-fields"><h3>Landing page sections</h3><p className="ow-muted">These reviewed copy fields populate the existing Dot page layout. Newlines are preserved; destinations must stay on local /website routes without query strings or fragments.</p>{landingFields.map(field => <div className="ow-landing-field" key={field.key}><label htmlFor={`ow-field-${field.key}`}>{field.label}</label>{field.kind === "url" ? <input id={`ow-field-${field.key}`} value={draft.pageFields?.[field.key] ?? field.value} onChange={event => update("pageFields", { ...draft.pageFields, [field.key]: event.target.value })} /> : <textarea id={`ow-field-${field.key}`} rows={field.value.includes("\n") ? 3 : 2} value={draft.pageFields?.[field.key] ?? field.value} onChange={event => update("pageFields", { ...draft.pageFields, [field.key]: event.target.value })} />}</div>)}</section>}
      <label htmlFor="ow-content">Additional editorial content · safe Markdown</label><textarea id="ow-content" rows={16} value={draft.content} onChange={event => update("content", event.target.value)} /><small>Headings, lists, quotes, bold and code are supported. HTML and Markdown links/images are inert. Add reviewed links separately.{landingFields ? " This is optional copy shown after the established landing layout." : ""}</small>
      <details className="ow-review"><summary>Draft writing assistant</summary><p>AI output changes this draft only. Review generated content before publishing.</p><CmsAiAssistant existingTitles={[]} currentTitle={draft.title} currentCategory={draft.placement} contentValue={draft.content} onContentChange={value => update("content", value)} onSelectSuggestion={suggestion => { update("title", suggestion.title); }} /></details>
      <h3>Reviewed media</h3><p className="ow-muted">Only eligible assets are listed. Expiry can make an asset unavailable after publication.</p><div className="ow-actions"><a className="ow-btn light" href="/admin/media-content" target="_blank" rel="noopener noreferrer">Open Media Studio<ArrowUpRight /></a><button className="ow-btn light" onClick={() => assets.refetch()}>Refresh assets</button></div>
      {assets.isLoading ? <div className="ow-skeleton" /> : assets.isError ? <div className="ow-error" role="alert">{assets.error.message}<button className="ow-btn light" onClick={() => assets.refetch()}>Retry</button></div> : !assets.data?.length ? <div className="ow-note">No eligible assets yet. Create media in the studio, then refresh this picker.</div> : assets.data.map(asset => <label className="ow-asset-choice" key={asset.id}><input type="checkbox" checked={draft.assetIds.includes(asset.id)} onChange={event => update("assetIds", event.target.checked ? [...draft.assetIds, asset.id] : draft.assetIds.filter(id => id !== asset.id))} /><span>{asset.title}<small>{asset.mediaType} · {asset.mimeType}{asset.expiresAt ? ` · Expires ${new Date(asset.expiresAt).toLocaleString()}${Date.parse(asset.expiresAt) <= Date.now() ? " — EXPIRED" : Date.parse(asset.expiresAt) < Date.now() + 604800000 ? " — expires within 7 days" : ""}` : " · No expiry"}</small></span></label>)}
      {draft.assetIds.some(id => !assets.data?.some(asset => asset.id === id)) && <div className="ow-note">Some attached assets are no longer eligible. <button className="ow-btn light" onClick={() => update("assetIds", draft.assetIds.filter(id => assets.data?.some(asset => asset.id === id)))}>Remove unavailable assets</button></div>}
      {draft.assetIds.length > 0 && <section className="ow-review"><h3>Attachment & thumbnail review</h3><p>Review every attachment's content, thumbnail and expiry separately. Thumbnails and file links below use the saved draft only.</p>{draft.assetIds.map(id => {
        const asset = assets.data?.find(item => item.id === id);
        const saved = record?.draft.assetIds.includes(id);
        const base = record ? `/api/website/manage/${encodeURIComponent(record.id)}/assets/${encodeURIComponent(id)}` : "";
        return <section key={id} className="ow-asset"><h3>{asset?.title ?? "Unavailable attachment"}</h3>{saved && asset ? <>{asset.thumbnail ? <img loading="lazy" src={`${base}/thumbnail`} alt={`Review thumbnail: ${asset.title}`} /> : <p>No thumbnail is available for this attachment. Review the original media in visitor preview.</p>}<a className="ow-btn light" href={`${base}/file?download=1`} download>Download attachment for review<ArrowUpRight /></a></> : <p>Save the draft to review this attachment's approved thumbnail and media.</p>}<small>{asset?.expiresAt ? `Expires ${new Date(asset.expiresAt).toLocaleString()}` : "No expiry information supplied."}</small></section>;
      })}</section>}
      <h3>Approved external links</h3>{draft.links.map((link, i) => <div className="ow-review" key={i}><label htmlFor={`ow-link-label-${i}`}>Link label</label><input id={`ow-link-label-${i}`} value={link.label} onChange={event => update("links", draft.links.map((item, n) => n === i ? { ...item, label: event.target.value } : item))} /><label htmlFor={`ow-link-url-${i}`}>HTTPS URL · no query or fragment</label><input type="url" id={`ow-link-url-${i}`} value={link.url} onChange={event => update("links", draft.links.map((item, n) => n === i ? { ...item, url: event.target.value } : item))} /><button className="ow-btn light" onClick={() => update("links", draft.links.filter((_, n) => n !== i))}>Remove link</button></div>)}<button className="ow-btn light" disabled={draft.links.length >= 20} onClick={() => update("links", [...draft.links, { label: "", url: "" }])}><Plus />Add link</button>
      <label htmlFor="ow-download">Approved downloadable text</label><textarea rows={5} id="ow-download" value={draft.downloadText} onChange={event => update("downloadText", event.target.value)} />
      {isCodeDeployments && <section className="ow-review"><h3>Individually reviewed Git summaries</h3><p>Write and approve each summary separately. No raw commit messages, README content or private branch names are imported automatically. Summaries are optional; absent views display an explicit unpublished notice.</p>{websiteGitReviewFields.map(field => <div key={field.key}><label htmlFor={`ow-git-${field.key}`}>{field.label}</label><textarea id={`ow-git-${field.key}`} rows={5} maxLength={20000} value={draft.gitDetails?.[field.key] ?? ""} onChange={event => update("gitDetails", { recentActivity: "", releaseTimeline: "", branchGraphSummary: "", readmeSummary: "", ...draft.gitDetails, [field.key]: event.target.value })} />{field.key === "releaseTimeline" && <small>Reviewed release notes / inferred events only. These are not verified production deployments; do not claim deployment success.</small>}</div>)}</section>}
      {isCodeDeployments && <div className="ow-review"><h3>Draft Git snapshot review</h3><p>{record?.git ? `Status: ${record.git.status} · Captured ${new Date(record.git.generatedAt).toLocaleString()}${record.git.incomplete ? " · Incomplete" : ""}` : "No reviewed Git snapshot is attached."}</p><button className="ow-btn light" disabled={busy || dirty || !record} onClick={() => action("git-capture")}>Capture draft Git snapshot</button><small>Save first. Capturing updates the draft version only. Review the exact snapshot below before publication.</small><WebsiteGitActivity git={record?.git} />{record && !dirty && <Link className="ow-btn light" href={`/website/preview/${record.id}`} target="_blank" rel="noopener noreferrer"><Eye />Review complete unpublished section</Link>}</div>}
      <div className="ow-actions" style={{ marginTop: 28 }}><button className="ow-btn" disabled={busy} onClick={() => action("save")}><Save />{busy ? "Working…" : "Save draft"}</button>{record && !dirty ? <Link className="ow-btn light" href={`/website/preview/${record.id}`} target="_blank" rel="noopener noreferrer"><Eye />Preview visitor mode</Link> : <button className="ow-btn light" disabled>Save before preview</button>}<button className="ow-btn acid" disabled={busy || dirty || !record || expired.length > 0} onClick={() => { setReview(true); setReviewed([]); }}>Review & publish</button></div>
      {review && <div className="ow-review"><h3>Make this revision public?</h3><p>Anyone can read this page, attached media, links, downloadable text and reviewed Git data. Publishing replaces the previous live revision.</p>{checklist.map(item => <label key={item}><input type="checkbox" checked={reviewed.includes(item)} onChange={event => setReviewed(old => event.target.checked ? [...old, item] : old.filter(value => value !== item))} />{item}</label>)}<div className="ow-actions"><button className="ow-btn" disabled={dirty || reviewed.length !== checklist.length || busy} onClick={() => action("publish")}>Confirm public publication</button><button className="ow-btn light" onClick={() => setReview(false)}>Cancel</button></div></div>}
      {record?.liveRevision && <div className="ow-review"><h3>Remove the published revision</h3><p>{builtinKey ? "Withdrawing restores the built-in default for this route. The draft and audit history are retained; the route itself remains available." : "Withdrawing removes this page from the public website. The draft and audit history are retained."}</p><button className="ow-btn light" disabled={busy || dirty} onClick={() => { if (window.confirm(builtinKey ? "Withdraw this revision and restore the built-in default for the route?" : "Withdraw the live page from the public website?")) action("withdraw"); }}>Withdraw live revision</button></div>}
      {record && <details className="ow-review"><summary>Editorial audit history</summary>{audit.isLoading ? <div className="ow-skeleton" /> : audit.isError ? <div className="ow-error">{audit.error.message}<button onClick={() => audit.refetch()}>Retry</button></div> : audit.data?.length ? <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", fontSize: 11 }}>{JSON.stringify(audit.data, null, 2)}</pre> : <p>No audit entries yet.</p>}</details>}
    </>}
  </aside></>;
}
