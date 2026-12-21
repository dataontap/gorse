import { useEffect, useState, type CSSProperties, type FormEvent } from "react";
import { useMutation } from "@tanstack/react-query";
import { Building2, ShieldCheck, LayoutDashboard, Palette, MessageSquare, LockKeyhole, FileText, Radio, Send, Bell } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { ReturnToOwner, WorkspaceSignOut } from "@/components/BrandWorkspaceSwitcher";
import { queryClient } from "@/lib/queryClient";
import {
  useWorkspaceContext, useWorkspaceOverview, useWorkspaceAgent, useBrandNotifications, workspaceRequest,
  safeWorkspaceColor, contrastInk, WORKSPACE_FONTS,
  type WorkspaceUser, type WorkspaceBrand, type WorkspaceContext, type WorkspaceOverview,
} from "@/hooks/use-brand-workspace";
import "@/brand-workspace.css";

export function WorkspaceLoading() {
  return <main className="bw-neutral p-8" aria-busy="true" aria-label="Loading workspace">
    <div className="mx-auto max-w-5xl space-y-8"><div className="bw-skeleton h-12 w-56" /><div className="bw-skeleton h-40" /><div className="bw-skeleton h-64" /><p className="text-sm">Loading your workspace…</p></div>
  </main>;
}
function Failure({ title, message, retry }: { title: string; message: string; retry?: () => void }) {
  return <div className="rounded-xl border bg-card p-6 space-y-3" role="alert"><LockKeyhole className="h-6 w-6 text-muted-foreground" /><h2 className="text-lg font-semibold">{title}</h2><p className="text-sm text-muted-foreground">{message}</p>{retry && <Button variant="outline" onClick={retry}>Try again</Button>}</div>;
}
function WorkspaceLogo({ brand }: { brand: WorkspaceBrand }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [brand.logoUrl]);
  let url: string | undefined;
  try {
    const parsed = new URL(brand.logoUrl ?? "", window.location.origin);
    if (brand.logoUrl && (parsed.protocol === "https:" || parsed.origin === window.location.origin)) url = parsed.href;
  } catch { /* show the initials fallback */ }
  if (brand.logoUrl && /^data:image\/(?:png|jpeg|webp);base64,[a-z0-9+/=\s]+$/i.test(brand.logoUrl)) url = brand.logoUrl;
  return url && !failed ? <img src={url} alt={`${brand.name} logo`} referrerPolicy="no-referrer" onError={() => setFailed(true)} className="h-12 w-12 rounded-lg border object-contain p-1 bg-card" /> :
    <span aria-label={brand.name} className="bw-mark flex h-12 w-12 shrink-0 items-center justify-center rounded-lg text-lg font-semibold">{brand.name.slice(0, 2).toUpperCase()}</span>;
}
function BrandingEditor({ brand, contextKey }: { brand: WorkspaceBrand; contextKey: string }) {
  const [primaryColor, setPrimary] = useState(safeWorkspaceColor(brand.primaryColor, "#285b76"));
  const [secondaryColor, setSecondary] = useState(safeWorkspaceColor(brand.secondaryColor, "#698796"));
  const [fontFamily, setFont] = useState<string>(WORKSPACE_FONTS.includes(brand.fontFamily as typeof WORKSPACE_FONTS[number]) ? brand.fontFamily! : "Figtree");
  const [networkDisplayName, setName] = useState(brand.networkDisplayName ?? "");
  const save = useMutation({
    mutationFn: () => workspaceRequest<unknown>(contextKey, "branding", "PATCH", { primaryColor, secondaryColor, fontFamily, networkDisplayName }),
    onSuccess: () => {
      const patch = { primaryColor, secondaryColor, fontFamily, networkDisplayName };
      queryClient.setQueryData<WorkspaceContext>(["/api/brand-workspace/context"], old => old ? { ...old, brand: { ...old.brand, ...patch } } : old);
      queryClient.setQueryData<WorkspaceOverview>(["/api/brand-workspace/overview", contextKey], old => old ? { ...old, brand: { ...old.brand, ...patch } } : old);
    },
  });
  return <Card><CardHeader><CardTitle>Brand identity</CardTitle><CardDescription>Changes apply only to {brand.name}. Brand assignment and logos are managed by your Owner.</CardDescription></CardHeader><CardContent>
    <form className="space-y-5 max-w-xl" onSubmit={event => { event.preventDefault(); save.mutate(); }}>
      <div className="grid gap-5 sm:grid-cols-2">
        <label className="space-y-2 text-sm font-medium"><span className="block">Primary color</span><Input type="color" value={primaryColor} onChange={event => setPrimary(event.target.value)} className="h-11 p-1" /><span className="block font-mono text-xs text-muted-foreground">{primaryColor}</span></label>
        <label className="space-y-2 text-sm font-medium"><span className="block">Secondary color</span><Input type="color" value={secondaryColor} onChange={event => setSecondary(event.target.value)} className="h-11 p-1" /><span className="block font-mono text-xs text-muted-foreground">{secondaryColor}</span></label>
      </div>
      <label className="block space-y-2 text-sm font-medium"><span className="block">Workspace font</span><select value={fontFamily} onChange={event => setFont(event.target.value)} className="w-full rounded-md border bg-background p-3">{WORKSPACE_FONTS.map(font => <option key={font}>{font}</option>)}</select></label>
      <label className="block space-y-2 text-sm font-medium"><span className="block">Network display name</span><Input value={networkDisplayName} maxLength={15} onChange={event => setName(event.target.value)} placeholder={brand.name} /><span className="text-xs text-muted-foreground">Up to 15 characters.</span></label>
      <p className="text-xs text-muted-foreground">Navigation and text keep accessible contrast, even with very light brand colors.</p>
      {save.isError && <p role="alert" className="text-sm text-destructive">{save.error.message}</p>}
      {save.isSuccess && <p role="status" className="text-sm">Brand identity saved.</p>}
      <Button type="submit" disabled={save.isPending}>{save.isPending ? "Saving…" : "Save brand identity"}</Button>
    </form>
  </CardContent></Card>;
}
function Advisor({ contextKey, brandName }: { contextKey: string; brandName: string }) {
  const { query, mutation } = useWorkspaceAgent(contextKey);
  const [message, setMessage] = useState("");
  function send(event: FormEvent) {
    event.preventDefault();
    if (!message.trim() || mutation.isPending) return;
    mutation.mutate({ message: message.trim() }, { onSuccess: () => setMessage("") });
  }
  return <Card><CardHeader><div className="flex flex-wrap justify-between gap-3"><div><CardTitle>Brand advisor</CardTitle><CardDescription className="mt-2">Read-only answers about {brandName}’s scoped overview. No account actions or platform tools.</CardDescription></div>
    <Button variant="outline" disabled={mutation.isPending || !query.data?.messages.length} onClick={() => mutation.mutate({ clear: true })}>Clear conversation</Button></div></CardHeader>
    <CardContent className="space-y-5">
      {query.isLoading ? <div className="bw-skeleton h-36" aria-label="Loading conversation" /> : query.isError ? <Failure title="Conversation unavailable" message={query.error.message} retry={() => { void query.refetch(); }} /> :
        <div className="max-h-[28rem] overflow-y-auto space-y-4" aria-live="polite" role="log">
          {!query.data?.messages.length && <div className="rounded-xl border border-dashed bg-muted/30 p-8 text-center"><MessageSquare className="h-7 w-7 mx-auto mb-3 text-muted-foreground" /><p className="font-medium">A clearer picture of your brand</p><p className="mt-1 text-sm text-muted-foreground">Ask about available capabilities, contracts, or offerings.</p></div>}
          {query.data?.messages.filter(item => item.role === "user" || item.role === "assistant").map((item, index) => <div key={index} className={`rounded-xl p-4 ${item.role === "user" ? "bg-muted ml-6" : "border mr-6"}`}><p className="mb-2 text-xs font-semibold text-muted-foreground">{item.role === "user" ? "You" : "Brand advisor"}</p><p className="whitespace-pre-wrap break-words text-sm leading-relaxed">{item.content}</p></div>)}
        </div>}
      {mutation.isPending && <div className="bw-skeleton h-12" role="status" aria-label="Updating conversation" />}
      {mutation.isError && <p role="alert" className="text-sm text-destructive">{mutation.error.message} Your message has been kept; try again.</p>}
      <form onSubmit={send} className="flex flex-col sm:flex-row gap-3"><label className="sr-only" htmlFor="brand-advisor-message">Message to brand advisor</label><Input id="brand-advisor-message" value={message} onChange={event => setMessage(event.target.value)} placeholder="What capabilities are available to this brand?" maxLength={4000} disabled={mutation.isPending || query.isError} /><Button className="gap-2" disabled={!message.trim() || mutation.isPending || query.isError || query.isLoading} type="submit"><Send className="h-4 w-4" />Send</Button></form>
    </CardContent>
  </Card>;
}
function Overview({ contextKey }: { contextKey: string }) {
  const query = useWorkspaceOverview(contextKey);
  if (query.isLoading) return <div aria-label="Loading brand overview" className="space-y-4"><div className="bw-skeleton h-28" /><div className="bw-skeleton h-56" /></div>;
  if (query.isError || !query.data) return <Failure title="Overview unavailable" message={query.error?.message ?? "No brand overview was returned."} retry={() => { void query.refetch(); }} />;
  const { contracts, offerings, capabilities } = query.data;
  return <div className="space-y-6">
    <Card><CardHeader><CardTitle className="text-base flex gap-2 items-center"><ShieldCheck className="h-5 w-5" />Your brand’s capabilities</CardTitle><CardDescription>Only capabilities available to this brand are shown.</CardDescription></CardHeader><CardContent>{capabilities.length ? <div className="flex flex-wrap gap-2">{capabilities.map(capability => <Badge variant="secondary" key={capability}>{capability.replace(/[_-]/g, " ")}</Badge>)}</div> : <p className="text-sm text-muted-foreground">No capabilities are enabled for this brand yet. Contact your Owner to review access.</p>}</CardContent></Card>
    <div className="grid gap-6 lg:grid-cols-[1.15fr_1fr]">
      {[{ title: "Contracts", items: contracts, Icon: FileText }, { title: "Offerings", items: offerings, Icon: Radio }].map(({ title, items, Icon }) => <Card key={title}><CardHeader><div className="flex justify-between items-center"><CardTitle className="text-base flex items-center gap-2"><Icon className="h-5 w-5 text-muted-foreground" />{title}</CardTitle><Badge variant="outline">{items.length}</Badge></div><CardDescription>Assigned to your brand · Read only</CardDescription></CardHeader><CardContent>{items.length ? <ul className="divide-y">{items.map(item => <li key={item.id} className="py-4 flex flex-wrap items-center justify-between gap-3"><span className="font-medium text-sm break-words">{item.name}</span><Badge variant="secondary">{item.status || "Not specified"}</Badge></li>)}</ul> : <div className="rounded-lg border border-dashed p-7 text-sm text-muted-foreground">No {title.toLowerCase()} are assigned to this brand.</div>}</CardContent></Card>)}
    </div>
  </div>;
}
function WorkspaceShell({ context, owner }: { context: WorkspaceContext; owner: boolean }) {
  const [tab, setTab] = useState("overview");
  const {query:notifications,markRead} = useBrandNotifications(context.contextKey);
  const unread = notifications.isError ? 0 : notifications.data?.notifications.filter(n => !n.isRead).length ?? 0;
  const brand = context.brand;
  const primary = safeWorkspaceColor(brand.primaryColor, "#285b76");
  const style = {
    "--primary": primary, "--primary-foreground": contrastInk(primary), "--ring": primary,
    "--bw-secondary": safeWorkspaceColor(brand.secondaryColor, "#698796"),
    fontFamily: WORKSPACE_FONTS.includes(brand.fontFamily as typeof WORKSPACE_FONTS[number]) ? `${brand.fontFamily}, sans-serif` : "Figtree, sans-serif",
  } as CSSProperties;
  const tabs = [{ id: "overview", label: "Overview", Icon: LayoutDashboard }, { id: "branding", label: "Brand identity", Icon: Palette }, { id: "advisor", label: "Brand advisor", Icon: MessageSquare }, {id:"notifications",label:`Notifications${unread ? ` (${unread})` : ""}`,Icon:Bell}];
  return <div className="brand-workspace" style={style}>
    <div className="bw-mobile md:hidden"><div className="bw-identity p-4 flex items-center gap-3"><WorkspaceLogo brand={brand} /><div className="min-w-0"><p className="font-semibold break-words">{brand.name}</p><p className="text-xs text-muted-foreground">Brand workspace · Restricted access</p></div></div></div>
    <aside className="bw-rail md:flex md:flex-col">
      <div className="bw-identity p-5 hidden md:flex items-center gap-3"><WorkspaceLogo brand={brand} /><div className="min-w-0"><p className="font-semibold break-words">{brand.name}</p><Badge variant="secondary" className="mt-1">BrandAdmin</Badge></div></div>
      <nav aria-label="Brand workspace" className="p-3 flex overflow-x-auto md:flex-col gap-1">{tabs.map(({ id, label, Icon }) => <button key={id} onClick={() => setTab(id)} aria-current={tab === id ? "page" : undefined} className="bw-nav rounded-md p-3 text-sm flex items-center gap-3 whitespace-nowrap text-left"><Icon className="h-4 w-4 shrink-0" />{label}</button>)}</nav>
      <div className="p-5 space-y-5 md:mt-auto">
        <div className="flex items-start gap-2 text-xs text-muted-foreground"><LockKeyhole className="h-4 w-4 shrink-0" /><span>Restricted to {brand.name}. Global administration is not available here.</span></div>
        {owner && <ReturnToOwner />}
        <WorkspaceSignOut />
      </div>
    </aside>
    <main className="bw-main p-5 md:p-8 lg:p-12">
      <div className="max-w-6xl mx-auto space-y-7">
        <header className="flex items-center justify-between gap-3"><p className="text-xs font-semibold tracking-widest uppercase text-muted-foreground">Brand operations / {tabs.find(item => item.id === tab)?.label}</p><Badge variant="outline" className="gap-1.5 shrink-0"><ShieldCheck className="h-3.5 w-3.5" />{owner ? "Owner workspace view" : "BrandAdmin"}</Badge></header>
        <section className="bw-cover rounded-xl p-6 md:p-8"><div className="flex items-center gap-2 text-xs text-muted-foreground mb-3"><Building2 className="h-4 w-4" />{brand.name}</div><h1 className="text-3xl md:text-4xl font-semibold tracking-tight">{tab === "overview" ? "Your brand, in focus." : tab === "branding" ? "Make it yours." : tab === "notifications" ? "Your brand’s updates." : "Understand your workspace."}</h1><p className="mt-3 text-sm text-muted-foreground max-w-xl leading-relaxed">{tab === "overview" ? "Review your contracts, explore your offerings, and see exactly what your brand can do." : tab === "branding" ? "Manage the colors, typography, and network name your brand uses." : tab === "notifications" ? "Verified updates to your brand identity, offerings, and contracts. No global or organization-wide alerts." : "Get answers grounded in your brand’s overview, without changing any data."}</p><div className="mt-5 h-1.5 w-20 rounded-full bw-swatch" /></section>
        {tab === "notifications" ? <Card><CardHeader><CardTitle>Brand notifications</CardTitle><CardDescription>Latest 100 updates · Updates automatically · Read status is personal</CardDescription></CardHeader><CardContent>
          {notifications.isLoading ? <p role="status">Loading notifications…</p> : notifications.isError ? <Failure title="Notifications unavailable" message="Access may have changed. Reload the workspace or try again." retry={() => {void notifications.refetch();}} /> : !notifications.data?.notifications.length ? <p className="text-sm text-muted-foreground">No brand updates yet. Events are recorded from the time this feature is enabled.</p> :
            <ul className="divide-y">{notifications.data.notifications.map(n => <li key={n.id} className="py-4 flex flex-wrap items-center justify-between gap-3"><div><p className={`text-sm ${n.isRead ? "" : "font-semibold"}`}>{n.message}</p><time className="text-xs text-muted-foreground" dateTime={n.createdAt}>{new Date(n.createdAt).toLocaleString()}</time></div>{n.isRead ? <Badge variant="outline">Read</Badge> : <Button variant="outline" size="sm" disabled={markRead.isPending} onClick={() => markRead.mutate(n.id)}>Mark as read</Button>}</li>)}</ul>}
          {markRead.isError && <p role="alert" className="text-sm text-destructive">Could not mark the notification as read. Please try again.</p>}
        </CardContent></Card> : tab === "overview" ? <Overview contextKey={context.contextKey} /> : tab === "branding" ? <BrandingEditor key={context.contextKey} brand={brand} contextKey={context.contextKey} /> : <Advisor key={context.contextKey} contextKey={context.contextKey} brandName={brand.name} />}
        <footer className="border-t pt-5 text-xs text-muted-foreground flex gap-2 items-center"><LockKeyhole className="h-3.5 w-3.5" />Brand-scoped workspace · {brand.name}</footer>
      </div>
    </main>
  </div>;
}
function ResolvedWorkspace({ user }: { user: WorkspaceUser }) {
  const context = useWorkspaceContext();
  const owner = (user.realRole ?? user.role) === "owner";
  const assigned = user.brandWorkspace && !("blocked" in user.brandWorkspace) ? user.brandWorkspace : null;
  if (context.isLoading) return <WorkspaceLoading />;
  if (context.isError || !context.data || !assigned || context.data.contextKey !== assigned.contextKey || context.data.brand.id !== assigned.brand.id) return (
    <main className="bw-neutral flex items-center justify-center p-6"><div className="max-w-lg w-full space-y-5"><Failure title="Workspace unavailable" message={context.error?.message ?? "Your brand context has changed. Reload to safely continue."} retry={() => window.location.reload()} />{owner && <ReturnToOwner />}</div></main>
  );
  return <WorkspaceShell key={context.data.contextKey} context={context.data} owner={owner} />;
}
export default function BrandWorkspace({ user }: { user: WorkspaceUser }) {
  // Do not request context, overview, or advisor data for an invalid assignment.
  const owner = (user.realRole ?? user.role) === "owner";
  useEffect(() => {
    if (window.location.pathname !== "/brand-workspace") window.history.replaceState(null, "", "/brand-workspace");
    try { sessionStorage.removeItem("postLoginReturnTo"); } catch { /* optional storage */ }
  }, []);
  if (!user.brandWorkspace || "blocked" in user.brandWorkspace) return (
    <main className="bw-neutral flex items-center justify-center p-6"><div className="max-w-lg w-full space-y-5"><Failure title="Brand workspace is not available" message="Your account does not have an active brand assignment. Ask your Owner to assign an active brand. No global administration access is available." retry={() => window.location.reload()} />{owner && <ReturnToOwner />}<WorkspaceSignOut /></div></main>
  );
  return <ResolvedWorkspace user={user} />;
}
