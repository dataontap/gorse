import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import {
  Briefcase,
  TrendingUp,
  Palette,
  Truck,
  CreditCard,
  PackageSearch,
  Activity,
  HelpCircle,
} from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { ThemeToggle } from "@/components/ThemeToggle";
import { LanguageSelector } from "@/components/LanguageSelector";
import { useLanguage } from "@/components/LanguageProvider";
import type { User, Organization } from "@shared/schema";
import { PaygOfferBanner } from "@/components/PaygOfferBanner";

// The Partner Portal is the single landing page for wholesale customers
// (role = "partner"). It mirrors the admin section's organisation-scoped
// pages — same React components, server enforces the org filter — but is
// presented as a tile grid scoped to the partner's brand operations rather
// than the full admin dashboard.
const TILES = [
  {
    titleKey: "partner.tile.wholesaleContracts.title",
    descKey: "partner.tile.wholesaleContracts.desc",
    href: "/partner/wholesale-contracts",
    icon: Briefcase,
    accent: "from-emerald-500/10 to-emerald-500/0 border-emerald-200 dark:border-emerald-800",
    iconColor: "text-emerald-600 dark:text-emerald-400",
    testId: "tile-partner-wholesale-contracts",
  },
  {
    titleKey: "partner.tile.businessPlanning.title",
    descKey: "partner.tile.businessPlanning.desc",
    href: "/partner/business-planning",
    icon: TrendingUp,
    accent: "from-emerald-500/10 to-emerald-500/0 border-emerald-200 dark:border-emerald-800",
    iconColor: "text-emerald-600 dark:text-emerald-400",
    testId: "tile-partner-business-planning",
  },
  {
    titleKey: "partner.tile.brandManagement.title",
    descKey: "partner.tile.brandManagement.desc",
    href: "/partner/brand-management",
    icon: Palette,
    accent: "from-emerald-500/10 to-emerald-500/0 border-emerald-200 dark:border-emerald-800",
    iconColor: "text-emerald-600 dark:text-emerald-400",
    testId: "tile-partner-brand-management",
  },
  {
    titleKey: "partner.tile.supplierManagement.title",
    descKey: "partner.tile.supplierManagement.desc",
    href: "/partner/supplier-management",
    icon: Truck,
    accent: "from-emerald-500/10 to-emerald-500/0 border-emerald-200 dark:border-emerald-800",
    iconColor: "text-emerald-600 dark:text-emerald-400",
    testId: "tile-partner-supplier-management",
  },
  {
    titleKey: "partner.tile.paymentMethods.title",
    descKey: "partner.tile.paymentMethods.desc",
    href: "/partner/payment-methods",
    icon: CreditCard,
    accent: "from-emerald-500/10 to-emerald-500/0 border-emerald-200 dark:border-emerald-800",
    iconColor: "text-emerald-600 dark:text-emerald-400",
    testId: "tile-partner-payment-methods",
  },
  {
    titleKey: "partner.tile.productCatalog.title",
    descKey: "partner.tile.productCatalog.desc",
    href: "/partner/product-catalog",
    icon: PackageSearch,
    accent: "from-emerald-500/10 to-emerald-500/0 border-emerald-200 dark:border-emerald-800",
    iconColor: "text-emerald-600 dark:text-emerald-400",
    testId: "tile-partner-product-catalog",
  },
  {
    titleKey: "partner.tile.activityDashboard.title",
    descKey: "partner.tile.activityDashboard.desc",
    href: "/partner/activity-dashboard",
    icon: Activity,
    accent: "from-emerald-500/10 to-emerald-500/0 border-emerald-200 dark:border-emerald-800",
    iconColor: "text-emerald-600 dark:text-emerald-400",
    testId: "tile-partner-activity-dashboard",
  },
  {
    titleKey: "partner.tile.helpCenter.title",
    descKey: "partner.tile.helpCenter.desc",
    href: "/partner/help-center",
    icon: HelpCircle,
    accent: "from-emerald-500/10 to-emerald-500/0 border-emerald-200 dark:border-emerald-800",
    iconColor: "text-emerald-600 dark:text-emerald-400",
    testId: "tile-partner-help-center",
  },
];

export default function PartnerPortal() {
  const { t } = useLanguage();
  const { data: user } = useQuery<User>({ queryKey: ["/api/auth/user"], retry: false });
  // Server filters /api/wnoc/organizations down to just the partner's own
  // org (or returns the full list for admin/owner). Display the first item
  // — for partners that's their wholesale company.
  const { data: orgs = [] } = useQuery<Organization[]>({ queryKey: ["/api/wnoc/organizations"] });
  const partnerOrg = orgs[0];

  return (
    <div className="min-h-screen bg-gradient-to-br from-background to-muted/30">
      <header className="sticky top-0 z-40 w-full border-b bg-background/80 dark:bg-background/80 backdrop-blur-md">
        <div className="container mx-auto px-4 h-16 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <img src="/favicon.png" alt="Dot" className="h-6 w-6" />
            <div>
              <h1 className="text-lg font-bold tracking-tight" data-testid="text-partner-portal-title">
                {t("partner.portalTitle")}
              </h1>
              <p className="text-xs text-muted-foreground hidden sm:block">
                {partnerOrg?.name ? `${partnerOrg.name} · ` : ""}{t("partner.portalSubtitle")}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <Badge
              variant="secondary"
              className="bg-emerald-100 text-emerald-800 dark:bg-emerald-900/30 dark:text-emerald-300"
              data-testid="badge-partner-role"
            >
              {t("partner.badge")}
            </Badge>
            <LanguageSelector />
            <ThemeToggle />
          </div>
        </div>
      </header>

      <div className="container mx-auto px-4 py-8">
        <div className="mb-8">
          <h2 className="text-2xl font-bold tracking-tight">
            {user?.name ? t("partner.welcomeWithName", { name: user.name }) : t("partner.welcome")}
          </h2>
          <p className="text-sm text-muted-foreground mt-1">
            {t("partner.welcomeSubtitle")}
          </p>
        </div>

        {/* Task #731: flagship new-number + GLOBAL PAYG offer — renders only
            when the server positively confirms the user has no line. */}
        <PaygOfferBanner className="mb-8" />

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {TILES.map((tile) => {
            const Icon = tile.icon;
            return (
              <Link key={tile.href} href={tile.href}>
                <a className="block group" data-testid={tile.testId}>
                  <Card
                    className={`h-full hover-elevate cursor-pointer transition-all border-l-4 bg-gradient-to-br ${tile.accent}`}
                  >
                    <CardHeader className="pb-3">
                      <div className="flex items-center gap-3">
                        <div className="p-2.5 rounded-lg bg-emerald-100 dark:bg-emerald-900/30">
                          <Icon className={`h-5 w-5 ${tile.iconColor}`} />
                        </div>
                        <CardTitle className="text-base">{t(tile.titleKey)}</CardTitle>
                      </div>
                    </CardHeader>
                    <CardContent>
                      <CardDescription className="text-sm">{t(tile.descKey)}</CardDescription>
                    </CardContent>
                  </Card>
                </a>
              </Link>
            );
          })}
        </div>
      </div>
    </div>
  );
}
