import { useQuery, useMutation } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { LogOut, Loader2, HelpCircle, FileText, Eye, UserCog, User as UserIcon, Briefcase, ShieldCheck, IdCard } from "lucide-react";
import { useLocation, Link } from "wouter";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { AdminInfoDialog } from "@/components/AdminInfoDialog";
import { ThemeToggle } from "@/components/ThemeToggle";
import { SystemLogo } from "@/components/SystemLogo";
import { LanguageSelector } from "@/components/LanguageSelector";
import { useLanguage } from "@/components/LanguageProvider";
import { useAppSignOut } from "@/hooks/use-app-sign-out";
import { AIAssistantCard } from "@/components/AIAssistantCard";
import { HiddenCapabilitiesDialog } from "@/components/HiddenCapabilitiesDialog";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useState, useEffect } from "react";
import type { User } from "@shared/schema";
import { PaygOfferBanner } from "@/components/PaygOfferBanner";

type AuthUser = User & {
  realRole?: string | null;
  viewAsRole?: "agent" | "user" | "tester" | "partner" | "admin" | "curp" | null;
};

export default function Home() {
  const [, setLocation] = useLocation();
  const { toast } = useToast();
  const { t } = useLanguage();
  const appSignOut = useAppSignOut();
  const [showAdminInfo, setShowAdminInfo] = useState(false);
  const [showHiddenCapabilities, setShowHiddenCapabilities] = useState(false);

  const { data: user, isLoading } = useQuery<AuthUser>({
    queryKey: ["/api/auth/user"],
  });

  // Customers who only have a SIM start on Plans, where their eSIM and data options are.
  const isSubscriber = (user?.role as string) === "user" || (user?.role as string) === "tester";
  const hasLine = !!user?.oxioLineId;
  const subs = useQuery<{ status: string | null }[]>({
    queryKey: ["/api/v1/me/subscriptions"],
    enabled: isSubscriber && hasLine,
  });
  const simOnly = hasLine && !!subs.data && !subs.data.some((s) => !["cancelled", "expired"].includes(s.status ?? ""));
  const choosing = isSubscriber && hasLine && subs.isLoading;

  const realRole = user?.realRole ?? user?.role;
  const isAdminOrOwner = realRole === "admin" || realRole === "owner";
  const currentViewAs = user?.viewAsRole ?? null;

  const setViewAsMutation = useMutation({
    mutationFn: (role: "agent" | "user" | "tester" | "partner" | "admin" | "curp") =>
      apiRequest("POST", "/api/auth/role-view", { role }),
    onSuccess: async (_data, role) => {
      await queryClient.invalidateQueries({ queryKey: ["/api/auth/user"] }, { throwOnError: true });
      await queryClient.invalidateQueries();
      toast({ title: t("home.previewStarted", { role: t(`home.role.${role}`) }) });
    },
    onError: (error: Error) => {
      toast({
        title: t("home.previewStartFailed"),
        description: error.message,
        variant: "destructive",
      });
    },
  });

  const exitViewAsMutation = useMutation({
    mutationFn: () => apiRequest("DELETE", "/api/auth/role-view"),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["/api/auth/user"] }, { throwOnError: true });
      await queryClient.invalidateQueries();
      toast({ title: t("home.previewExited") });
    },
    onError: (error: Error) => {
      toast({
        title: t("home.previewExitFailed"),
        description: error.message,
        variant: "destructive",
      });
    },
  });

  // Subscriber portal: drop end-users (or admins previewing as user via the
  // role-view banner) into /me so they never see the staff dashboard.
  // Partners (and admins previewing as partner) land in the wholesale portal.
  // Genuine Agents keep their queue landing; Agent previews start in My account.
  // Owners/Admins signing in at "/" also start in My account.
  useEffect(() => {
    if (!isLoading && user && !choosing) {
      const effectiveRole = user.role as string;
      if (effectiveRole === "user" || effectiveRole === "tester") {
        setLocation(simOnly ? "/me/plans" : "/me");
      } else if (effectiveRole === "partner") {
        setLocation("/partner");
      } else if (effectiveRole === "curp") {
        setLocation("/curp");
      } else if (effectiveRole === "agent") {
        setLocation(user.viewAsRole === "agent" ? "/me" : "/agent");
      } else if ((effectiveRole === "owner" || effectiveRole === "admin") && !user.viewAsRole && window.location.pathname === "/") {
        // Owners and Admins always start in My account; the staff dashboard
        // stays reachable at /home and the Admin hub from the account menu.
        setLocation("/me");
      }
    }
  }, [isLoading, user, choosing, simOnly, setLocation]);

  // Close the "What's hidden" dialog whenever preview mode ends so it doesn't
  // re-appear on the next preview session.
  useEffect(() => {
    if (!currentViewAs && showHiddenCapabilities) {
      setShowHiddenCapabilities(false);
    }
  }, [currentViewAs, showHiddenCapabilities]);

  const [showLogoutConfirm, setShowLogoutConfirm] = useState(false);

  const handleLogout = async () => {
    setShowLogoutConfirm(false);
    try {
      await appSignOut();
    } catch {
      toast({
        title: t("common.error"),
        description: "Failed to logout. Please try again.",
        variant: "destructive",
      });
    }
  };

  if (isLoading || isSubscriber) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gradient-to-br from-blue-50 to-indigo-100 dark:from-blue-950 dark:to-indigo-950">
      <div className="container mx-auto px-4 py-8">
        <div className="flex justify-between items-center mb-8">
          <div 
            className="cursor-pointer hover:opacity-80 transition-opacity" 
            onClick={() => setLocation("/")}
            title={user?.email}
          >
            <SystemLogo variant="full" className="h-20 w-auto max-w-[260px]" data-testid="home-header-logo" />
          </div>
          <div className="flex items-center space-x-3">
            <div className="flex items-center space-x-2">
              <LanguageSelector />
              <ThemeToggle />
              {user && (user.role === "owner" || user.role === "admin") && (
                <Link to="/admin">
                  <Button variant="outline" data-testid="button-admin">
                    <SystemLogo variant="icon" className="mr-2 h-4 w-4" data-testid="home-admin-button-logo" />
                    {t("nav.admin")}
                  </Button>
                </Link>
              )}
              <Button onClick={() => setShowLogoutConfirm(true)} variant="outline" size="icon" data-testid="button-logout" className="rounded-full">
                <LogOut className="h-4 w-4" />
              </Button>
            </div>
          </div>
        </div>

        <Dialog open={showLogoutConfirm} onOpenChange={setShowLogoutConfirm}>
          <DialogContent className="sm:max-w-[425px]">
            <DialogHeader>
              <DialogTitle>{t("home.confirmLogout")}</DialogTitle>
              <DialogDescription>
                {t("home.logoutMessage")}
              </DialogDescription>
            </DialogHeader>
            <DialogFooter className="flex gap-2 sm:gap-0">
              <Button variant="outline" onClick={() => setShowLogoutConfirm(false)}>{t("common.cancel")}</Button>
              <Button variant="destructive" onClick={handleLogout}>{t("common.logout")}</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        <div className="max-w-4xl mx-auto">
          {/* Task #731: flagship new-number + GLOBAL PAYG offer — renders only
              when the server positively confirms the user has no line. */}
          <PaygOfferBanner className="mb-6" />
          {isAdminOrOwner && (
            <Card className="mb-6" data-testid="card-home-personal-auto-reload">
              <CardHeader className="pb-3">
                <CardTitle className="text-base">Your own wireless reload settings</CardTitle>
                <CardDescription>Manage your personal default-on 1 GB reload preference, limits and history. Mock approvals collect no money; automatic carrier delivery remains blocked until provider verification.</CardDescription>
              </CardHeader>
              <CardContent className="flex flex-wrap gap-2">
                <Button variant="outline" size="sm" asChild><Link href="/me/usage" data-testid="link-home-auto-reload">My usage & auto-reload</Link></Button>
                <Button variant="outline" size="sm" asChild><Link href="/me/settings" data-testid="link-home-reload-settings">My settings · Preferences</Link></Button>
              </CardContent>
            </Card>
          )}
          <Card className="mb-6" data-testid="card-home-hero">
            <CardHeader>
              <CardTitle>{t("home.heroTitle")}</CardTitle>
              <CardDescription>
                {t("home.heroSubtitle")}
              </CardDescription>
            </CardHeader>
            <CardContent>
              <div className="space-y-4">
                <p className="text-sm text-muted-foreground">
                  {t("home.heroDescription")}
                </p>
                <div className="flex gap-3">
                  <Button
                    asChild
                    variant="outline"
                    className="px-6 py-2 rounded-md font-medium"
                  >
                    <a
                      href="https://gorse.dotmobile.app/me"
                      data-testid="button-home-my-plan"
                    >
                      <FileText className="w-4 h-4 mr-2" />
                      {t("home.myPlan")}
                    </a>
                  </Button>
                </div>
              </div>
            </CardContent>
          </Card>

          {user && (
            <div className="mb-6" data-testid="section-home-ai-assistant">
              <AIAssistantCard user={user} />
            </div>
          )}

          {isAdminOrOwner && (
            <Card
              className="mb-6 border-l-4 border-amber-500 bg-amber-50/40 dark:bg-amber-900/10"
              data-testid="card-home-role-preview"
            >
              <CardHeader className="pb-3">
                <div className="flex items-center gap-3">
                  <div className="p-2.5 rounded-lg bg-amber-100 dark:bg-amber-900/30">
                    <Eye className="h-5 w-5 text-amber-600 dark:text-amber-400" />
                  </div>
                  <div>
                    <CardTitle className="text-base">{t("home.rolePreviewTitle")}</CardTitle>
                    <CardDescription>{t("home.rolePreviewDesc")}</CardDescription>
                  </div>
                </div>
              </CardHeader>
              <CardContent>
                {currentViewAs ? (
                  <div className="flex flex-col gap-3">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <div className="text-sm" data-testid="text-home-role-preview-current">
                        {t("home.previewingAs", { role: t(`home.role.${currentViewAs}`) })}
                      </div>
                      <Button
                        variant="default"
                        size="sm"
                        onClick={() => exitViewAsMutation.mutate()}
                        disabled={exitViewAsMutation.isPending}
                        data-testid="button-home-role-preview-exit"
                        className="gap-2"
                      >
                        {exitViewAsMutation.isPending ? (
                          <Loader2 className="h-4 w-4 animate-spin" />
                        ) : (
                          <LogOut className="h-4 w-4" />
                        )}
                        {t("home.exitPreview")}
                      </Button>
                    </div>
                    <button
                      type="button"
                      onClick={() => setShowHiddenCapabilities(true)}
                      className="self-start text-sm text-amber-700 dark:text-amber-300 underline-offset-2 hover:underline focus:underline focus:outline-none"
                      data-testid="link-home-hidden-capabilities"
                    >
                      {t("home.previewHiddenLink")}
                    </button>
                  </div>
                ) : (
                  <div className="flex flex-wrap gap-2">
                    {realRole === "owner" && (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => setViewAsMutation.mutate("admin")}
                        disabled={setViewAsMutation.isPending}
                        data-testid="button-home-role-preview-admin"
                        className="gap-2"
                      >
                        <ShieldCheck className="h-4 w-4 text-amber-600" />
                        {t("home.previewAsAdmin")}
                      </Button>
                    )}
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => setViewAsMutation.mutate("agent")}
                      disabled={setViewAsMutation.isPending}
                      data-testid="button-home-role-preview-agent"
                      className="gap-2"
                    >
                      <UserCog className="h-4 w-4 text-teal-500" />
                      {t("home.previewAsAgent")}
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => setViewAsMutation.mutate("partner")}
                      disabled={setViewAsMutation.isPending}
                      data-testid="button-home-role-preview-partner"
                      className="gap-2"
                    >
                      <Briefcase className="h-4 w-4 text-indigo-500" />
                      {t("home.previewAsPartner")}
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => setViewAsMutation.mutate("user")}
                      disabled={setViewAsMutation.isPending}
                      data-testid="button-home-role-preview-user"
                      className="gap-2"
                    >
                      <UserIcon className="h-4 w-4 text-gray-500" />
                      {t("home.previewAsUser")}
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => setViewAsMutation.mutate("tester")}
                      disabled={setViewAsMutation.isPending}
                      data-testid="button-home-role-preview-tester"
                      className="gap-2"
                    >
                      <UserIcon className="h-4 w-4 text-violet-500" />
                      {t("home.previewAsTester")}
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => setViewAsMutation.mutate("curp")}
                      disabled={setViewAsMutation.isPending}
                      data-testid="button-home-role-preview-curp"
                      className="gap-2"
                    >
                      <IdCard className="h-4 w-4 text-emerald-500" />
                      {t("home.previewAsCurp")}
                    </Button>
                  </div>
                )}
              </CardContent>
            </Card>
          )}

          <div className="grid gap-4 md:grid-cols-3 items-stretch">
            <Link href="/product-catalog">
              <Card className="cursor-pointer hover:shadow-md transition-all hover:border-blue-300 dark:hover:border-blue-700 h-full">
                <CardHeader>
                  <CardTitle className="text-lg">{t("home.productCatalog")}</CardTitle>
                </CardHeader>
                <CardContent>
                  <p className="text-sm text-muted-foreground">
                    {t("home.productCatalogDesc")}
                  </p>
                </CardContent>
              </Card>
            </Link>

            <Link href="/admin/coverage">
              <Card className="cursor-pointer hover:shadow-md transition-all hover:border-blue-300 dark:hover:border-blue-700 h-full">
                <CardHeader>
                  <CardTitle className="text-lg">{t("home.globalRoaming")}</CardTitle>
                </CardHeader>
                <CardContent>
                  <p className="text-sm text-muted-foreground">
                    {t("home.globalRoamingDesc")}
                  </p>
                </CardContent>
              </Card>
            </Link>

            <Link href="/wnoc">
              <Card className="cursor-pointer hover:shadow-md transition-all hover:border-blue-300 dark:hover:border-blue-700 h-full">
                <CardHeader>
                  <CardTitle className="text-lg leading-tight">{t("home.wnocTitle")}</CardTitle>
                </CardHeader>
                <CardContent>
                  <p className="text-sm text-muted-foreground">
                    {t("home.wnocDesc")}
                  </p>
                </CardContent>
              </Card>
            </Link>
          </div>

          <div className="mt-4">
            <Link href="/media">
              <Card className="cursor-pointer hover:shadow-md transition-all hover:border-fuchsia-300 dark:hover:border-fuchsia-700" data-testid="card-media-gallery">
                <CardContent className="flex items-center gap-4 py-4">
                  <div className="p-2.5 bg-gradient-to-br from-fuchsia-500 to-pink-500 rounded-lg">
                    <HelpCircle className="h-5 w-5 text-white" />
                  </div>
                  <div>
                    <h3 className="font-semibold text-foreground">Media Gallery</h3>
                    <p className="text-sm text-muted-foreground">Browse published audio and video content</p>
                  </div>
                </CardContent>
              </Card>
            </Link>
          </div>

          <div className="mt-4">
            <Link href="/help-center">
              <Card className="cursor-pointer hover:shadow-md transition-all hover:border-blue-300 dark:hover:border-blue-700">
                <CardContent className="flex items-center gap-4 py-4">
                  <div className="p-2.5 bg-gradient-to-br from-blue-500 to-cyan-500 rounded-lg">
                    <HelpCircle className="h-5 w-5 text-white" />
                  </div>
                  <div>
                    <h3 className="font-semibold text-foreground">{t("home.helpCenter")}</h3>
                    <p className="text-sm text-muted-foreground">{t("home.helpCenterDesc")}</p>
                  </div>
                </CardContent>
              </Card>
            </Link>
          </div>
        </div>

        <AdminInfoDialog 
          open={showAdminInfo}
          onOpenChange={setShowAdminInfo}
        />

        {currentViewAs && (
          <HiddenCapabilitiesDialog
            open={showHiddenCapabilities}
            onOpenChange={setShowHiddenCapabilities}
            role={currentViewAs}
          />
        )}
      </div>
    </div>
  );
}
