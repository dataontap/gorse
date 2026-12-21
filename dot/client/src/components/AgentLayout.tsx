import { useEffect, useRef, useState } from "react";
import { Link, useLocation } from "wouter";
import { useQuery, useMutation } from "@tanstack/react-query";
import {
  Inbox,
  Headset,
  Users,
  LogOut,
  Loader2,
  Circle,
  BarChart3,
  UserSearch,
  Activity,
  Wrench,
  MessageSquare,
  ClipboardCheck,
  Menu,
  CircleUserRound,
} from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useCommonsUnreads, commonsAlertCount } from "@/components/CommonsUnreadBadge";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ThemeToggle } from "@/components/ThemeToggle";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { useAppSignOut } from "@/hooks/use-app-sign-out";
import { useLogoutConfirm } from "@/components/LogoutConfirmDialog";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";
import type { AgentPresence, AgentProfile, User } from "@shared/schema";

interface AgentLayoutProps {
  children: React.ReactNode;
}

interface MeAgent {
  user: Pick<User, "id" | "role" | "email" | "firstName" | "lastName">;
  profile: AgentProfile | null;
  presence: AgentPresence | null;
  isAdmin: boolean;
}

const STATUS_LABEL: Record<string, string> = {
  available: "Available",
  busy: "Busy",
  away: "Away",
  offline: "Offline",
};
const STATUS_COLOR: Record<string, string> = {
  available: "text-green-500",
  busy: "text-orange-500",
  away: "text-yellow-500",
  offline: "text-muted-foreground",
};

export function AgentLayout({ children }: AgentLayoutProps) {
  const [location, setLocation] = useLocation();
  const appSignOut = useAppSignOut();
  const { toast } = useToast();
  const [mobileOpen, setMobileOpen] = useState(false);
  const { data: authUser } = useQuery<{ viewAsRole?: string | null }>({ queryKey: ["/api/auth/user"] });
  useEffect(() => { setMobileOpen(false); }, [location]);
  useEffect(() => {
    const desktop = window.matchMedia("(min-width: 768px)");
    const closeOnDesktop = () => { if (desktop.matches) setMobileOpen(false); };
    desktop.addEventListener("change", closeOnDesktop);
    return () => desktop.removeEventListener("change", closeOnDesktop);
  }, []);

  const meQuery = useQuery<MeAgent>({ queryKey: ["/api/support-agent/me"] });
  const status = meQuery.data?.presence?.status ?? "available";
  const commonsUnreads = useCommonsUnreads();
  const commonsAlerts = commonsAlertCount(commonsUnreads.data);

  const setStatus = useMutation({
    mutationFn: async (next: string) =>
      apiRequest("PUT", "/api/support-agent/me/status", { status: next }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["/api/support-agent/me"] }),
  });

  const statusRef = useRef(status);
  useEffect(() => {
    statusRef.current = status;
  }, [status]);
  const idleAutoRef = useRef(false);
  const lastActivityRef = useRef(Date.now());

  useEffect(() => {
    let active = true;
    const IDLE_MS = 5 * 60 * 1000;

    const tick = async () => {
      if (!active) return;
      const idleFor = Date.now() - lastActivityRef.current;
      let payload: { status?: string } = {};
      if (idleFor >= IDLE_MS && statusRef.current === "available") {
        payload = { status: "away" };
        idleAutoRef.current = true;
      } else if (idleFor < IDLE_MS && statusRef.current === "away" && idleAutoRef.current) {
        payload = { status: "available" };
        idleAutoRef.current = false;
      }
      try {
        await fetch("/api/support-agent/me/heartbeat", {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        if (payload.status) {
          queryClient.invalidateQueries({ queryKey: ["/api/support-agent/me"] });
        }
      } catch {
        /* network blip — next tick will retry */
      }
    };
    tick();
    const heartbeatId = setInterval(tick, 30 * 1000);

    const markActive = () => {
      lastActivityRef.current = Date.now();
    };
    const events: Array<keyof WindowEventMap> = ["mousemove", "keydown", "scroll", "click", "touchstart"];
    events.forEach((e) => window.addEventListener(e, markActive, { passive: true }));

    // Fire-and-forget close on tab unload so the server can immediately end
    // the work session with reason="logout" (no need to wait for the 90s
    // stale sweep). We try sendBeacon first because it's the only reliable
    // mechanism while the document is being torn down, and fall back to a
    // keepalive fetch which most modern browsers also honor through unload.
    let unloadFired = false;
    const fireOfflineBeacon = () => {
      if (unloadFired) return;
      unloadFired = true;
      const body = JSON.stringify({ status: "offline" });
      try {
        if (typeof navigator !== "undefined" && typeof navigator.sendBeacon === "function") {
          const blob = new Blob([body], { type: "application/json" });
          if (navigator.sendBeacon("/api/support-agent/me/heartbeat", blob)) return;
        }
      } catch {
        /* fall through to fetch */
      }
      try {
        fetch("/api/support-agent/me/heartbeat", {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body,
          keepalive: true,
        }).catch(() => {});
      } catch {
        /* best-effort */
      }
    };
    // pagehide fires on real navigation/close (including mobile Safari's
    // bfcache eviction). We deliberately do NOT listen on visibilitychange,
    // because that fires on every tab switch and minimize, which would
    // wrongly end a still-active work session.
    const onPageHide = () => fireOfflineBeacon();
    const onBeforeUnload = () => fireOfflineBeacon();
    window.addEventListener("beforeunload", onBeforeUnload);
    window.addEventListener("pagehide", onPageHide);

    return () => {
      active = false;
      clearInterval(heartbeatId);
      events.forEach((e) => window.removeEventListener(e, markActive));
      window.removeEventListener("beforeunload", onBeforeUnload);
      window.removeEventListener("pagehide", onPageHide);
    };
  }, []);

  const navItems = [
    { href: "/agent", label: "Queue", icon: Inbox, exact: true },
    { href: "/agent/my-tickets", label: "My Tickets", icon: Headset },
    { href: "/agent/online", label: "Agents Online", icon: Users },
    { href: "/agent/kpis", label: "My KPIs", icon: BarChart3 },
    { href: "/agent/crm", label: "Customer Lookup", icon: UserSearch },
    { href: "/communications-review", label: "Communications Review", icon: ClipboardCheck },
  ];

  const handleLogout = async () => {
    try {
      await appSignOut({
        beforeSignOut: () =>
          fetch("/api/support-agent/me/heartbeat", {
            method: "POST",
            credentials: "include",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ status: "offline" }),
          }),
      });
    } catch {
      toast({ title: "Error", description: "Failed to logout", variant: "destructive" });
    }
  };
  const logoutConfirm = useLogoutConfirm(handleLogout);

  const isActive = (href: string, exact?: boolean) =>
    exact ? location === href : location === href || location.startsWith(href + "/");

  return (
    <div className="min-h-screen bg-background flex flex-col md:flex-row">
      <header className="md:hidden sticky z-40 flex items-center justify-between gap-2 border-b bg-background px-4 py-3" style={{ top: "var(--role-banner-offset, 0px)" }}>
        <DropdownMenu modal={false} open={mobileOpen} onOpenChange={setMobileOpen}>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" className="gap-2" data-testid="button-agent-mobile-nav" aria-label="Agent workspace menu">
              <Menu className="h-4 w-4" /> Agent menu
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-64 md:hidden" collisionPadding={{ bottom: 84, top: 8, left: 8, right: 8 }}>
            <DropdownMenuLabel>Agent workspace</DropdownMenuLabel>
            {[
              ...navItems,
              { href: "/admin/agent-console", label: "Routing Health", icon: Users },
              { href: "/admin/support-ops", label: "Support Ops", icon: Wrench },
              { href: "/commons", label: "Commons", icon: MessageSquare },
              { href: "/wnoc", label: "WNOC Dashboard", icon: Activity },
              { href: "/me", label: "My account", icon: CircleUserRound },
            ].map((item) => (
              <DropdownMenuItem key={item.href} asChild>
                <Link href={item.href} aria-current={isActive(item.href, "exact" in item && item.exact) ? "page" : undefined} onClick={() => setMobileOpen(false)}>
                  <item.icon className="h-4 w-4" /> {item.label}
                </Link>
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
        <Button asChild variant="ghost" size="sm"><Link href="/me" data-testid="link-agent-mobile-account">My account</Link></Button>
      </header>
      <aside className="hidden md:flex shrink-0 flex-col w-64 border-r border-border bg-card sticky" style={{ top: "var(--role-banner-offset, 0px)", height: "calc(100dvh - var(--role-banner-offset, 0px))" }}>
        <div className="p-4 border-b border-border">
          <Link to="/agent" className="flex items-center gap-2">
            <Headset className="h-6 w-6 text-primary" />
            <div>
              <div className="font-semibold text-sm">Agent Console</div>
              <div className="text-xs text-muted-foreground">Support routing</div>
            </div>
          </Link>
        </div>
        <nav aria-label="Agent workspace" className="flex-1 min-h-0 p-3 space-y-1 overflow-y-auto">
          <Link href="/me" data-testid="link-agent-account" className="flex items-center gap-3 px-3 py-2 rounded-md text-sm font-medium hover:bg-accent">
            <CircleUserRound className="h-4 w-4" /> My account
          </Link>
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = isActive(item.href, item.exact);
            return (
              <Link
                key={item.href}
                to={item.href}
                aria-current={active ? "page" : undefined}
                data-testid={`link-agent-nav-${item.href.replace(/\//g, "-").replace(/^-/, "")}`}
                className={cn(
                  "flex items-center gap-3 px-3 py-2 rounded-md text-sm font-medium transition-colors",
                  active
                    ? "bg-primary text-primary-foreground"
                    : "text-muted-foreground hover:bg-accent hover:text-accent-foreground",
                )}
              >
                <Icon className="h-4 w-4 shrink-0" />
                {item.label}
              </Link>
            );
          })}
          {/* Staff-wide links (Task #606): agents get read/work access to the
              Agent Console, Support Ops, and the WNOC dashboard; admin-only
              actions inside those pages stay hidden/rejected for agents. */}
          <Link
            to="/admin/agent-console"
            data-testid="link-agent-nav-admin"
            className={cn(
              "flex items-center gap-3 px-3 py-2 rounded-md text-sm font-medium transition-colors",
              location.startsWith("/admin/agent-console")
                ? "bg-primary text-primary-foreground"
                : "text-muted-foreground hover:bg-accent hover:text-accent-foreground",
            )}
          >
            <Users className="h-4 w-4 shrink-0" />
            Routing Health
          </Link>
          <Link
            to="/admin/support-ops"
            data-testid="link-agent-nav-support-ops"
            className={cn(
              "flex items-center gap-3 px-3 py-2 rounded-md text-sm font-medium transition-colors",
              location.startsWith("/admin/support-ops")
                ? "bg-primary text-primary-foreground"
                : "text-muted-foreground hover:bg-accent hover:text-accent-foreground",
            )}
          >
            <Wrench className="h-4 w-4 shrink-0" />
            Support Ops
          </Link>
          <Link
            to="/commons"
            data-testid="link-agent-nav-commons"
            className={cn(
              "flex items-center gap-3 px-3 py-2 rounded-md text-sm font-medium transition-colors",
              location.startsWith("/commons")
                ? "bg-primary text-primary-foreground"
                : "text-muted-foreground hover:bg-accent hover:text-accent-foreground",
            )}
          >
            <MessageSquare className="h-4 w-4 shrink-0" />
            Commons
            {commonsAlerts > 0 && (
              <span
                className="ml-auto flex h-4 min-w-4 items-center justify-center rounded-full bg-red-500 px-1 text-[10px] font-semibold leading-none text-white"
                data-testid="badge-agent-nav-commons"
              >
                {commonsAlerts > 99 ? "99+" : commonsAlerts}
              </span>
            )}
          </Link>
          <Link
            to="/wnoc"
            data-testid="link-agent-nav-wnoc"
            className={cn(
              "flex items-center gap-3 px-3 py-2 rounded-md text-sm font-medium transition-colors",
              location.startsWith("/wnoc")
                ? "bg-primary text-primary-foreground"
                : "text-muted-foreground hover:bg-accent hover:text-accent-foreground",
            )}
          >
            <Activity className="h-4 w-4 shrink-0" />
            WNOC Dashboard
          </Link>
        </nav>
        <div className={cn("p-3 border-t border-border space-y-2", authUser?.viewAsRole && "pb-20")}>
          {meQuery.data?.user && (
            <div className="px-2 py-1 text-xs text-muted-foreground">
              <div className="font-medium text-foreground truncate">
                {meQuery.data.user.firstName ?? ""} {meQuery.data.user.lastName ?? ""}
              </div>
              <div className="truncate">{meQuery.data.user.email}</div>
              {meQuery.data.profile && (
                <div className="mt-1">
                  Tier {meQuery.data.profile.tier} · {meQuery.data.profile.skills.length} skills
                </div>
              )}
            </div>
          )}
          <div className="space-y-1">
            <label className="text-xs text-muted-foreground px-2">Status</label>
            <Select
              value={status}
              onValueChange={(v) => setStatus.mutate(v)}
            >
              <SelectTrigger data-testid="select-agent-status" className="h-8">
                <SelectValue>
                  <span className="flex items-center gap-2">
                    <Circle className={cn("h-2 w-2 fill-current", STATUS_COLOR[status])} />
                    {STATUS_LABEL[status]}
                  </span>
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="available">Available</SelectItem>
                <SelectItem value="busy">Busy</SelectItem>
                <SelectItem value="away">Away</SelectItem>
                <SelectItem value="offline">Offline</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="flex items-center justify-between">
            <ThemeToggle />
            <Button
              variant="ghost"
              size="sm"
              onClick={logoutConfirm.request}
              data-testid="button-agent-logout"
            >
              <LogOut className="h-4 w-4 mr-1.5" />
              Logout
            </Button>
            {logoutConfirm.dialog}
          </div>
          {setStatus.isPending && (
            <div className="text-xs text-muted-foreground flex items-center gap-1">
              <Loader2 className="h-3 w-3 animate-spin" /> updating…
            </div>
          )}
        </div>
      </aside>

      <main className="flex-1 min-w-0">
        <div className="container max-w-7xl mx-auto px-4 sm:px-6 py-6 md:py-8">
          {children}
        </div>
      </main>
    </div>
  );
}
