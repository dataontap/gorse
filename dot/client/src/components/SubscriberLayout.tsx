import { useState } from "react";
import type { CSSProperties } from "react";
import { Link, useLocation } from "wouter";
import { useQuery } from "@tanstack/react-query";
import {
  Bot,
  MessagesSquare,
  Home,
  Smartphone,
  ShoppingBag,
  Activity,
  Receipt,
  Wallet,
  Bell, LifeBuoy,
  Settings,
  LogOut,
  Menu,
  X,
  Headset,
  Globe,
  CircleUserRound,
  ClipboardCheck,
  Shield,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { NotificationCenter } from "@/components/NotificationCenter";
import { ThemeToggle } from "@/components/ThemeToggle";
import { SystemLogo } from "@/components/SystemLogo";
import { LanguageSelector } from "@/components/LanguageSelector";
import { useLanguage } from "@/components/LanguageProvider";
import { Sheet, SheetContent, SheetTitle, SheetDescription } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { usePortalContext, isPortalPreviewSession } from "@/hooks/use-portal";
import { safeWorkspaceColor, contrastInk, WORKSPACE_FONTS } from "@/hooks/use-brand-workspace";
import "@/styles/subscriber-portal.css";
import { useAppSignOut } from "@/hooks/use-app-sign-out";
import { useLogoutConfirm } from "@/components/LogoutConfirmDialog";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";
import type { User } from "@shared/schema";

interface SubscriberLayoutProps {
  children: React.ReactNode;
}

export function SubscriberLayout({ children }: SubscriberLayoutProps) {
  const [location, setLocation] = useLocation();
  const appSignOut = useAppSignOut();
  const { t } = useLanguage();
  const { toast } = useToast();
  const [mobileOpen, setMobileOpen] = useState(false);

  const { data: user } = useQuery<User>({ queryKey: ["/api/auth/user"] });
  const portal = usePortalContext(!!user);
  const preview = portal.data?.preview === true || isPortalPreviewSession();
  // The normal /me keeps the classic Dot look; brand identity and feature
  // gating apply only to an Owner's read-only portal preview from Brand Management.
  const brand = preview ? portal.data?.brand : undefined;
  const primary = safeWorkspaceColor(brand?.primaryColor, "#285b76");
  const secondary = safeWorkspaceColor(brand?.secondaryColor, "#77929a");
  const portalStyle = (preview ? {
    "--primary": primary, "--primary-foreground": contrastInk(primary), "--ring": primary,
    "--secondary": secondary, "--secondary-foreground": contrastInk(secondary),
    fontFamily: (WORKSPACE_FONTS as readonly string[]).includes(brand?.fontFamily ?? "") ? `"${brand!.fontFamily}", sans-serif` : "Figtree, sans-serif",
  } : {}) as CSSProperties;
  const BrandMark = !preview ? (
    <SystemLogo variant="icon" className="h-8 w-auto max-w-32" data-testid="subscriber-header-logo" />
  ) : <span className="flex items-center gap-2 min-w-0">
    {brand?.logoUrl && <img key={brand.logoUrl} src={brand.logoUrl} alt="" className="h-8 max-w-24 object-contain" onError={event => { event.currentTarget.style.display = "none"; }} />}
    <span className="font-semibold truncate">{brand?.name || "My account"}</span>
  </span>;

  const effectiveRole = (user as (User & { viewAsRole?: string | null }) | undefined)?.viewAsRole ?? user?.role;
  const isTester = effectiveRole === "tester";
  const isStaff = !preview && !((user as (User & { viewAsRole?: string }) | undefined)?.viewAsRole) && !!user && (user.role === "agent" || user.role === "admin" || user.role === "owner");
  const navItems = [
    { href: "/me", label: t("subscriber.nav.home"), icon: Home, exact: true },
    { href: "/me/plans", label: t("subscriber.nav.plans"), icon: Smartphone },
    { href: "/me/store", label: t("subscriber.nav.store"), icon: ShoppingBag },
    { href: "/me/usage", label: t("subscriber.nav.usage"), icon: Activity },
    ...(!preview || portal.data?.features?.user360 ? [{ href: "/me/user360", label: t("subscriber.nav.user360"), icon: CircleUserRound }] : []),
    ...(!preview || portal.data?.features?.network ? [{ href: "/me/network", label: t("subscriber.nav.network"), icon: Globe }] : []),
    ...(isTester ? [{ href: "/me/service-tests", label: t("subscriber.nav.serviceTests"), icon: ClipboardCheck }] : []),
    { href: "/me/billing", label: t("subscriber.nav.billing"), icon: Receipt },
    ...(!preview ? [{ href: "/me/wallet", label: t("subscriber.nav.wallet"), icon: Wallet }] : []),
    ...(!preview ? [{ href: "/me/agents", label: t("subscriber.nav.agents"), icon: Bot }] : []),
    ...(!preview ? [{ href: "/me/bitchat", label: t("subscriber.nav.bitchat"), icon: MessagesSquare }] : []),
    ...(!preview ? [{href:"/me/notifications",label:"Notifications",icon:Bell}] : []),
    { href: "/me/support", label: t("subscriber.nav.support"), icon: LifeBuoy },
    { href: "/me/settings", label: t("subscriber.nav.settings"), icon: Settings },
    ...(!preview ? [{ href: "/communications-review", label: "Advanced Core Settings", icon: ClipboardCheck }] : []),
    ...(isStaff ? [{ href: "/agent", label: "Agent workspace", icon: Headset }] : []),
    ...(isStaff && (user?.role === "admin" || user?.role === "owner") ? [{ href: "/admin", label: "Admin", icon: Shield }] : []),
  ];

  const isActive = (href: string, exact?: boolean) => {
    if (exact) return location === href;
    return location === href || location.startsWith(href + "/");
  };

  const handleLogout = async () => {
    try {
      await appSignOut();
    } catch {
      toast({ title: t("common.error"), description: "An unexpected error occurred.", variant: "destructive" });
    }
  };
  const logoutConfirm = useLogoutConfirm(handleLogout);

  const SidebarBody = (
    <div className="flex flex-col h-full">
      <div className="p-4 border-b border-border flex items-center justify-between min-h-[65px]">
        <Link to="/me" className="flex items-center gap-2">
          {BrandMark}
        </Link>
        <div className="hidden md:block">
          {!preview && <NotificationCenter customer />}
        </div>
        <button
          className="md:hidden p-1 text-muted-foreground"
          onClick={() => setMobileOpen(false)}
          aria-label="Close menu"
          data-testid="button-close-mobile-nav"
        >
          <X className="h-5 w-5" />
        </button>
      </div>

      <nav className="flex-1 p-3 space-y-1 overflow-y-auto">
        {navItems.map((item) => {
          const Icon = item.icon;
          const active = isActive(item.href, item.exact);
          return (
            <Link
              key={item.href}
              to={item.href}
              aria-current={active ? "page" : undefined}
              onClick={() => setMobileOpen(false)}
              data-testid={`link-subscriber-nav-${item.href.replace(/\//g, "-").replace(/^-/, "")}`}
              className={cn(
                "flex items-center gap-3 px-3 py-2 rounded-md text-sm font-medium transition-colors",
                active
                  ? "bg-primary text-primary-foreground"
                  : "text-muted-foreground hover:bg-accent hover:text-accent-foreground"
              )}
            >
              <Icon className="h-4 w-4 shrink-0" />
              <span>{item.label}</span>
            </Link>
          );
        })}
      </nav>

      <div className="p-3 border-t border-border space-y-2">
        {user && (
          <div className="px-3 py-2 text-xs text-muted-foreground" data-testid="text-current-user-email">
            <div className="truncate font-medium text-foreground">
              {user.firstName || user.lastName
                ? `${user.firstName ?? ""} ${user.lastName ?? ""}`.trim()
                : user.email}
            </div>
            <div className="truncate">{user.email}</div>
          </div>
        )}
        <div className="flex items-center justify-between px-1">
          <div className="flex items-center gap-1">
            <LanguageSelector />
            <ThemeToggle />
          </div>
          <Button
            variant="ghost"
            size="sm"
            onClick={logoutConfirm.request}
            data-testid="button-subscriber-logout"
          >
            <LogOut className="h-4 w-4 mr-1.5" />
            {t("common.logout")}
          </Button>
        </div>
      </div>
    </div>
  );

  return (
    <div className={cn(preview && "subscriber-portal", "min-h-[100dvh] bg-background")} style={portalStyle}>
      {/* Mobile top bar — sticks just below the role-preview banner when present */}
      <div
        className="md:hidden sticky z-40 flex items-center justify-between gap-3 border-b border-border bg-background/95 backdrop-blur px-4 py-3 min-h-[57px]"
        style={{ top: "var(--role-banner-offset, 0px)" }}
      >
        <Link to="/me" className="flex items-center gap-2">
          {BrandMark}
        </Link>
        <div className="flex items-center gap-1">
          {!preview && <NotificationCenter customer />}
          <Button
            variant="ghost"
            size="icon"
            onClick={() => setMobileOpen(true)}
            aria-label="Open menu"
            aria-expanded={mobileOpen}
            aria-controls="subscriber-mobile-menu"
            data-testid="button-open-mobile-nav"
          >
            <Menu className="h-5 w-5" />
          </Button>
        </div>
      </div>

      <div className="flex">
        {/* Desktop sidebar — offset below the role-preview banner when present */}
        <aside
          className="hidden md:flex flex-col w-64 border-r border-border bg-card sticky"
          style={{
            top: "var(--role-banner-offset, 0px)",
            height: "calc(100dvh - var(--role-banner-offset, 0px))",
          }}
        >
          {SidebarBody}
        </aside>

        {/* Mobile drawer — opens below the role-preview banner so it stays visible */}
        <Sheet open={mobileOpen} onOpenChange={setMobileOpen}>
          <SheetContent side="left" id="subscriber-mobile-menu" className="p-0 w-72 max-w-[85%] [&>button]:hidden" style={{ ...portalStyle, top: "var(--role-banner-offset, 0px)", height: "calc(100dvh - var(--role-banner-offset, 0px))" }}>
            <SheetTitle className="sr-only">Subscriber navigation</SheetTitle>
            <SheetDescription className="sr-only">Your account, plans and service navigation</SheetDescription>
            {SidebarBody}
          </SheetContent>
        </Sheet>
        {logoutConfirm.dialog}

        <main className="flex-1 min-w-0">
          <div className="container max-w-6xl mx-auto px-4 sm:px-6 py-6 md:py-8">
            {preview && <div className="portal-readonly rounded-md border px-4 py-3 mb-5 text-sm" role="status"><strong>Read-only subscriber preview.</strong> You are viewing your own account. Purchases and service changes are unavailable.</div>}
            {preview && portal.isError && <div className="rounded-md border p-3 mb-5 text-sm text-muted-foreground" role="status">Brand details are temporarily unavailable. Your personal account is unchanged. <button className="underline underline-offset-2" onClick={() => portal.refetch()}>Retry</button></div>}
            {preview && (location.startsWith("/me/network") || location.startsWith("/me/user360")) && portal.isLoading ? <div className="space-y-4"><Skeleton className="h-12 w-64" /><Skeleton className="h-64 w-full" /></div>
              : preview && ((location.startsWith("/me/network") && !portal.data?.features?.network) || (location.startsWith("/me/user360") && !portal.data?.features?.user360)) ? <section className="border rounded-xl p-8 space-y-3"><Globe className="h-8 w-8 text-muted-foreground" /><h1 className="text-xl font-semibold">This feature is not available</h1><p className="text-sm text-muted-foreground">This portal does not currently include this feature. Your account and services are unchanged.</p><Link to="/me" className="text-sm underline underline-offset-4">Back to my account</Link></section> : children}
          </div>
        </main>
      </div>
    </div>
  );
}
