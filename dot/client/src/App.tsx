import DotCheckout from "./dot/Checkout";
import { useEffect } from "react";
import { Redirect, Switch, Route, useLocation, Router as WouterRouter } from "wouter";
import { ClerkProvider, Show } from "@clerk/react";
import { queryClient } from "./lib/queryClient";
import { QueryClientProvider, useQuery } from "@tanstack/react-query";
import { clerkPubKey, clerkProxyUrl, basePath, stripBase, buildClerkAppearance, buildClerkLocalization } from "@/lib/clerk";
import { AuthBridge, isPublicEntry } from "@/components/AuthBridge";
import { isAuthPath, consumeStashedReturnTo } from "@/lib/auth-return";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ProtectedRoute } from "@/components/ProtectedRoute";
import { AdminRoute } from "@/components/AdminRoute";
import { OwnerRoute } from "@/components/OwnerRoute";
import { SubscriberRoute } from "@/components/SubscriberRoute";
import { TesterRoute } from "@/components/TesterRoute";
import { PartnerRoute } from "@/components/PartnerRoute";
import { CurpRoute } from "@/components/CurpRoute";
import { AgentRoute } from "@/components/AgentRoute";
import { TaaSHelpPill } from "@/components/TaaSHelpPill";
import { WalkthroughHint } from "@/components/WalkthroughHint";
import { SpendingLimitNotification } from "@/components/spending-limit-notification";
import { RoleViewBanner } from "@/components/RoleViewBanner";
import { PortalSessionSync } from "@/components/PortalSessionSync";
import { RecoveryModeBanner } from "@/components/RecoveryModeBanner";
import { ThemeProvider, useTheme } from "@/components/ThemeProvider";
import { LanguageProvider, useLanguage } from "@/components/LanguageProvider";
import NotFound from "@/pages/not-found";


import Home from "@/pages/home";
import CreatePlan from "@/pages/create-plan";
import ActivityDashboard from "@/pages/activity-dashboard";
import AdminDashboard from "@/pages/admin";
import CommonsPage from "@/pages/commons";
import AdminServiceTemplates from "@/pages/admin-service-templates";
import AdminBossDiagnostics from "@/pages/admin-boss-diagnostics";
import AdminBossKnowledge from "@/pages/admin-boss-knowledge";
import AdminMigration from "@/pages/admin-migration";
import AdminTemplateDetails from "@/pages/admin-template-details";
import AdminCMS from "@/pages/admin-cms";
import AdminRfiRfq from "@/pages/admin-rfi-rfq";
import AdminRfiRfqWorkspace from "@/pages/admin-rfi-rfq-workspace";
import {
  BillingOverview,
  BillingModelRegistry,
  BillingRoles,
  BillingAuditTrail,
  BillingRuns,
  BillingSpecs,
  BillingRateTables,
  BillingInvoiceReview,
  BillingOverrideConsole,
} from "@/pages/admin-partner-billing";
import WNOC from "@/pages/wnoc";
import ProductCatalog from "@/pages/product-catalog";
import AdminTaxManagement from "@/pages/admin-tax-management";
import AdminPhoneNumberManagement from "@/pages/admin-phone-numbers";
import AdminCoverage from "@/pages/admin-coverage";
import AdminEsimInventory from "@/pages/admin-esim-inventory";
import AdminLineManagement from "@/pages/admin-line-management";
import AdminTopupReconcile from "@/pages/admin-topup-reconcile";
import AdminAutoReloadLiveTest from "@/pages/admin-auto-reload-live-test";
import AdminCurpManagement from "@/pages/admin-curp-management";
import CurpLookup from "@/pages/curp-lookup";
import AdminSimProfiles from "@/pages/admin-sim-profiles";
import AdminDeviceManagement from "@/pages/admin-device-management";
import AdminDeviceIntelligence from "@/pages/admin-device-intelligence";
import AdminTokenMinting from "@/pages/admin-token-minting";
import AdminShopifyACP from "@/pages/admin-shopify-acp";
import AdminStripeACP from "@/pages/admin-stripe-acp";
import AdminAcpConfig from "@/pages/admin-acp-config";
import AdminAiConfig from "@/pages/admin-ai-config";
import AdminDataConfigurations from "@/pages/admin-data-configurations";
import AdminUsers from "@/pages/admin-users";
import AdminGroups from "@/pages/admin-groups";
import AdminInvites from "@/pages/admin-invites";
import AdminAccessRequests from "@/pages/admin-access-requests";
import AdminContracts from "@/pages/admin-contracts";
import AdminUserProfile from "@/pages/admin-user-profile";
import AdminPrivacyManager from "@/pages/admin-privacy-manager";
import HelpCenter from "@/pages/help-center";
import AboutOxio from "@/pages/about-oxio";
import AdminNumberPortability from "@/pages/admin-number-portability";
import AdminCheckCoverage from "@/pages/admin-check-coverage";
import AdminImeiSearch from "@/pages/admin-imei-search";
import SupportPage from "@/pages/support";
import AdminBusinessPlanning from "@/pages/admin-business-planning";
import AdminBusinessPlanningEditor from "@/pages/admin-business-planning-editor";
import AdminLawfulIntercept from "@/pages/admin-lawful-intercept";
import AdminProductRoadmap from "@/pages/admin-product-roadmap";
import AdminSsoManagement from "@/pages/admin-sso-management";
import AdminSupplierManagement from "@/pages/admin-supplier-management";
import AdminBrandManagement from "@/pages/admin-brand-management";
import AdminCarrierManagement from "@/pages/admin-carrier-management";
import AdminBrandIq from "@/pages/admin-brand-iq";
import AdminValueExchange from "@/pages/admin-value-exchange";
import AdminBusinessIntelligence from "@/pages/admin-business-intelligence";
import AdminWholesaleContracts from "@/pages/admin-wholesale-contracts";
import AdminNetworkSlices from "@/pages/admin-network-slices";
import AdminPaymentMethods from "@/pages/admin-payment-methods";
import AdminServiceProfiles from "@/pages/admin-service-profiles";
import AdminDevelopers from "@/pages/admin-developers";
import AdminCampaigns from "@/pages/admin-campaigns";
import AdminOtaCellBroadcast from "@/pages/admin-ota-cell-broadcast";
import AdminRoleManagement from "@/pages/admin-role-management";
import AdminEthos from "@/pages/admin-ethos";
import AdminReleaseGate from "@/pages/admin-release-gate";
import AdminSystemConfigurations from "@/pages/admin-system-configurations";
import AdminEsimAuthentication from "@/pages/admin-esim-authentication";
import AdminSensorStream from "@/pages/admin-sensor-stream";
import AdminSensorStreamMulti from "@/pages/admin-sensor-stream-multi";
import AdminOrders from "@/pages/admin-orders";
import AdminLifecycleManagement from "@/pages/admin-lifecycle-management";
import AdminMaintenanceOperations from "@/pages/admin-maintenance-operations";
import AdminRetrospectives from "@/pages/admin-retrospectives";
import AdminStandups from "@/pages/admin-standups";
import AdminAiHarness from "@/pages/admin-ai-harness";
import AdminInvestigations from "@/pages/admin-investigations";
import AdminInvestigationDetail from "@/pages/admin-investigation-detail";
import AdminActivityMonitor from "@/pages/admin-activity-monitor";
import AdminCustomGptEsim from "@/pages/admin-custom-gpt-esim";
import AdminRiskManagement from "@/pages/admin-risk-management";
import AdminMediaContent from "@/pages/admin-media-content";
import AdminMarketResearch from "@/pages/admin-market-research";
import AdminCdrExplorer from "@/pages/admin-cdr-explorer";
import MediaGallery from "@/pages/media-gallery";
import AdminCodex from "@/pages/admin-codex";
import AdminSalesKpis from "@/pages/admin-sales-kpis";
import MeHome from "@/pages/me-home";
import MeStore from "@/pages/me-store";
import MePlans from "@/pages/me-plans";
import BroadbandAvailability from "@/pages/broadband-availability";
import BroadbandSubscriptionPage from "@/pages/broadband-subscription";
import BroadbandDeviceConfig from "@/pages/broadband-device-config";
import MeUsage from "@/pages/me-usage";
import MeNetwork, { LegacyOverviewRedirect } from "@/pages/me-network";
import MeServiceTests from "@/pages/me-service-tests";
import CommunicationsReviewPage from "@/pages/communications-review";
import CallRulesPage from "@/pages/call-rules";
import MeBilling from "@/pages/me-billing";
import MeWallet from "@/pages/me-wallet";
import { CustomerInbox } from "./pages/customer-inbox";
import MeSupport from "@/pages/me-support";
import MeAgents from "@/pages/me-agents";
import MeBitchat from "@/pages/me-bitchat";
import AgentQueue from "@/pages/agent/agent-queue";
import AgentMyTickets from "@/pages/agent/agent-my-tickets";
import AgentsOnline from "@/pages/agent/agents-online";
import AgentTicketDetail from "@/pages/agent/agent-ticket-detail";
import AgentKpisPage from "@/pages/agent/agent-kpis";
import AgentCrm from "@/pages/agent/agent-crm";
import AdminAgentConsole from "@/pages/admin/admin-agent-console";
import AdminSupportOps from "@/pages/admin/admin-support-ops";
import MeSettings from "@/pages/me-settings";
import { StaffUser360 } from "@/pages/user360";
import PartnerPortal from "@/pages/partner-portal";
import HelpCenterPage from "@/pages/help-center";
import ReferralPage from "@/pages/referral";
import AdminWalkthroughs from "@/pages/admin-walkthroughs";
import AdminLitHelp from "@/pages/admin-lithelp";
import EsimFreeCheckout from "@/pages/esim-free-checkout";
import { BrandWorkspaceGate } from "@/components/BrandWorkspaceGate";

// "/" is always a public landing page for anonymous visitors (never a
// redirect to sign-in). Signed-in visitors go straight to their portal: Home
// routes by effective role (subscriber → /me, partner → /partner, …).
function DotEntry(){
  useEffect(()=>{
    const {pathname,search,hash}=window.location;
    window.location.replace((isAuthPath(pathname)?pathname.replace(/\/$/,''):'/')+search+hash);
  },[]);
  return null;
}
function HomeRedirect() {
  return (
    <>
      <Show when="signed-in">
        <ProtectedRoute>
          <Home />
        </ProtectedRoute>
      </Show>
      <Show when="signed-out">
        <DotEntry />
      </Show>
    </>
  );
}

function Router() {
  return (
    <Switch>
      <Route path="/checkout"><ProtectedRoute><DotCheckout /></ProtectedRoute></Route>
      {/* Dot's own form (dot/Public.tsx) is the only sign-in. Older addresses open it too. */}
      <Route path="/login" component={DotEntry} />
      <Route path="/signup" component={DotEntry} />
      <Route path="/sign-in/*?" component={DotEntry} />
      <Route path="/sign-up/*?" component={DotEntry} />
      {/* Task #671: public referral landing page (no auth) */}
      <Route path="/r/:code" component={ReferralPage} />
      <Route path="/website/*?" component={DotEntry} />
      <Route path="/support"><ProtectedRoute><SupportPage /></ProtectedRoute></Route>
      <Route path="/" component={HomeRedirect} />
      <Route path="/home">
        <ProtectedRoute>
          <Home />
        </ProtectedRoute>
      </Route>
      <Route path="/communications-review/rules">
        <ProtectedRoute>
          <CallRulesPage />
        </ProtectedRoute>
      </Route>
      <Route path="/communications-review">
        <ProtectedRoute>
          <CommunicationsReviewPage />
        </ProtectedRoute>
      </Route>
      <Route path="/create-plan">
        <ProtectedRoute>
          <CreatePlan />
        </ProtectedRoute>
      </Route>
      <Route path="/activity">
        <ProtectedRoute>
          <ActivityDashboard />
        </ProtectedRoute>
      </Route>
      <Route path="/admin">
        <AdminRoute>
          <AdminDashboard />
        </AdminRoute>
      </Route>
      <Route path="/commons">
        <AgentRoute>
          <CommonsPage />
        </AgentRoute>
      </Route>
      <Route path="/admin/codex">
        <AdminRoute>
          <AdminCodex />
        </AdminRoute>
      </Route>
      <Route path="/admin/sales-kpis">
        <AdminRoute>
          <AdminSalesKpis />
        </AdminRoute>
      </Route>
      <Route path="/admin/activity-monitor">
        <AdminRoute>
          <AdminActivityMonitor />
        </AdminRoute>
      </Route>
      <Route path="/admin/custom-gpt-esim">
        <AgentRoute>
          <AdminCustomGptEsim />
        </AgentRoute>
      </Route>
      <Route path="/admin/shopify-acp">
        <AdminRoute>
          <AdminShopifyACP />
        </AdminRoute>
      </Route>
      <Route path="/admin/stripe-acp">
        <AdminRoute>
          <AdminStripeACP />
        </AdminRoute>
      </Route>
      <Route path="/admin/token-minting">
        <AdminRoute>
          <AdminTokenMinting />
        </AdminRoute>
      </Route>
      <Route path="/admin/phone-numbers">
        <AdminRoute>
          <AdminPhoneNumberManagement />
        </AdminRoute>
      </Route>
      <Route path="/admin/service-templates">
        <AdminRoute>
          <AdminServiceTemplates />
        </AdminRoute>
      </Route>
      <Route path="/admin/boss-diagnostics">
        <AdminRoute>
          <AdminBossDiagnostics />
        </AdminRoute>
      </Route>
      <Route path="/admin/boss-knowledge">
        <OwnerRoute>
          <AdminBossKnowledge />
        </OwnerRoute>
      </Route>
      <Route path="/admin/migration">
        <OwnerRoute>
          <AdminMigration />
        </OwnerRoute>
      </Route>
      <Route path="/admin/service-templates/:id">
        <AdminRoute>
          <AdminTemplateDetails />
        </AdminRoute>
      </Route>
      <Route path="/admin/cms/edit/:id">
        <AdminRoute>
          <AdminCMS />
        </AdminRoute>
      </Route>
      <Route path="/admin/cms/new">
        <AdminRoute>
          <AdminCMS />
        </AdminRoute>
      </Route>
      <Route path="/admin/cms">
        <AdminRoute>
          <AdminCMS />
        </AdminRoute>
      </Route>
      <Route path="/activity-dashboard">
        <ProtectedRoute>
          <ActivityDashboard />
        </ProtectedRoute>
      </Route>
      <Route path="/wnoc/:tab?">
        <AgentRoute>
          <WNOC />
        </AgentRoute>
      </Route>
      <Route path="/product-catalog">
        <ProtectedRoute>
          <ProductCatalog />
        </ProtectedRoute>
      </Route>
      <Route path="/admin/tax-management">
        <AdminRoute>
          <AdminTaxManagement />
        </AdminRoute>
      </Route>
      <Route path="/admin/coverage">
        <AdminRoute>
          <AdminCoverage />
        </AdminRoute>
      </Route>
      <Route path="/admin/esim-authentication">
        <AdminRoute>
          <AdminEsimAuthentication />
        </AdminRoute>
      </Route>
      <Route path="/admin/esim-inventory">
        <AdminRoute>
          <AdminEsimInventory />
        </AdminRoute>
      </Route>
      <Route path="/admin/line-management">
        <AdminRoute>
          <AdminLineManagement />
        </AdminRoute>
      </Route>
      <Route path="/admin/topup-reconciliation">
        <AdminRoute>
          <AdminTopupReconcile />
        </AdminRoute>
      </Route>
      <Route path="/admin/curp-management">
        <AdminRoute>
          <AdminCurpManagement />
        </AdminRoute>
      </Route>
      <Route path="/admin/sim-profiles">
        <AdminRoute>
          <AdminSimProfiles />
        </AdminRoute>
      </Route>
      <Route path="/admin/device-management">
        <AdminRoute>
          <AdminDeviceManagement />
        </AdminRoute>
      </Route>
      <Route path="/admin/device-intelligence">
        <AdminRoute>
          <AdminDeviceIntelligence />
        </AdminRoute>
      </Route>
      <Route path="/admin/sensor-stream/multi">
        <AdminRoute>
          <AdminSensorStreamMulti />
        </AdminRoute>
      </Route>
      <Route path="/admin/sensor-stream">
        <AdminRoute>
          <AdminSensorStream />
        </AdminRoute>
      </Route>
      <Route path="/admin/acp-config">
        <AdminRoute>
          <AdminAcpConfig />
        </AdminRoute>
      </Route>
      <Route path="/admin/ai-config">
        <AdminRoute>
          <AdminAiConfig />
        </AdminRoute>
      </Route>
      <Route path="/admin/supplier-management">
        <AdminRoute>
          <AdminSupplierManagement />
        </AdminRoute>
      </Route>
      <Route path="/admin/carrier-management">
        <AdminRoute>
          <AdminCarrierManagement />
        </AdminRoute>
      </Route>
      <Route path="/admin/brand-management">
        <AdminRoute>
          <AdminBrandManagement />
        </AdminRoute>
      </Route>
      <Route path="/admin/brand-iq">
        <AdminRoute>
          <AdminBrandIq />
        </AdminRoute>
      </Route>
      <Route path="/admin/value-exchange">
        <AdminRoute>
          <AdminValueExchange />
        </AdminRoute>
      </Route>
      <Route path="/admin/business-intelligence">
        <AdminRoute>
          <AdminBusinessIntelligence />
        </AdminRoute>
      </Route>
      <Route path="/admin/ai-harness">
        <AdminRoute>
          <AdminAiHarness />
        </AdminRoute>
      </Route>
      <Route path="/admin/wholesale-contracts">
        <AdminRoute>
          <AdminWholesaleContracts />
        </AdminRoute>
      </Route>
      <Route path="/admin/payment-methods">
        <AdminRoute>
          <AdminPaymentMethods />
        </AdminRoute>
      </Route>
      <Route path="/admin/service-profiles">
        <AdminRoute>
          <AdminServiceProfiles />
        </AdminRoute>
      </Route>
      <Route path="/admin/network-slices">
        <AdminRoute>
          <AdminNetworkSlices />
        </AdminRoute>
      </Route>
      <Route path="/admin/maintenance-operations">
        <AdminRoute>
          <AdminMaintenanceOperations />
        </AdminRoute>
      </Route>
      <Route path="/admin/retrospectives">
        <AdminRoute>
          <AdminRetrospectives />
        </AdminRoute>
      </Route>
      <Route path="/admin/standups">
        <AdminRoute>
          <AdminStandups />
        </AdminRoute>
      </Route>
      <Route path="/agent/tickets/:id">
        <AgentRoute>
          <AgentTicketDetail />
        </AgentRoute>
      </Route>
      <Route path="/agent/my-tickets">
        <AgentRoute>
          <AgentMyTickets />
        </AgentRoute>
      </Route>
      <Route path="/agent/online">
        <AgentRoute>
          <AgentsOnline />
        </AgentRoute>
      </Route>
      <Route path="/agent/kpis">
        <AgentRoute>
          <AgentKpisPage />
        </AgentRoute>
      </Route>
      <Route path="/agent/crm">
        <AgentRoute>
          <AgentCrm />
        </AgentRoute>
      </Route>
      <Route path="/agent">
        <AgentRoute>
          <AgentQueue />
        </AgentRoute>
      </Route>
      <Route path="/admin/agent-console">
        <AgentRoute>
          <AdminAgentConsole />
        </AgentRoute>
      </Route>
      <Route path="/admin/support-ops">
        <AgentRoute>
          <AdminSupportOps />
        </AgentRoute>
      </Route>
      <Route path="/admin/rfi-rfq/:id">
        <AdminRoute>
          <AdminRfiRfqWorkspace />
        </AdminRoute>
      </Route>
      <Route path="/admin/rfi-rfq">
        <AdminRoute>
          <AdminRfiRfq />
        </AdminRoute>
      </Route>
      <Route path="/admin/billing">
        <AdminRoute>
          <BillingOverview />
        </AdminRoute>
      </Route>
      <Route path="/admin/billing/models">
        <AdminRoute>
          <BillingModelRegistry />
        </AdminRoute>
      </Route>
      <Route path="/admin/billing/roles">
        <AdminRoute>
          <BillingRoles />
        </AdminRoute>
      </Route>
      <Route path="/admin/billing/runs">
        <AdminRoute>
          <BillingRuns />
        </AdminRoute>
      </Route>
      <Route path="/admin/billing/specs">
        <AdminRoute>
          <BillingSpecs />
        </AdminRoute>
      </Route>
      <Route path="/admin/billing/rate-tables">
        <AdminRoute>
          <BillingRateTables />
        </AdminRoute>
      </Route>
      <Route path="/admin/billing/invoices">
        <AdminRoute>
          <BillingInvoiceReview />
        </AdminRoute>
      </Route>
      <Route path="/admin/billing/overrides">
        <AdminRoute>
          <BillingOverrideConsole />
        </AdminRoute>
      </Route>
      <Route path="/admin/billing/audit">
        <AdminRoute>
          <BillingAuditTrail />
        </AdminRoute>
      </Route>
      <Route path="/admin/investigations/:id">
        <AdminRoute>
          <AdminInvestigationDetail />
        </AdminRoute>
      </Route>
      <Route path="/admin/investigations">
        <AdminRoute>
          <AdminInvestigations />
        </AdminRoute>
      </Route>
      <Route path="/admin/data-configurations">
        <AdminRoute>
          <AdminDataConfigurations />
        </AdminRoute>
      </Route>
      <Route path="/admin/users">
        <AdminRoute>
          <AdminUsers />
        </AdminRoute>
      </Route>
      <Route path="/admin/groups">
        <AdminRoute>
          <AdminGroups />
        </AdminRoute>
      </Route>
      <Route path="/admin/invites">
        <AdminRoute>
          <AdminInvites />
        </AdminRoute>
      </Route>
      <Route path="/admin/access-requests">
        <OwnerRoute>
          <AdminAccessRequests />
        </OwnerRoute>
      </Route>
      <Route path="/admin/contracts">
        <AdminRoute>
          <AdminContracts />
        </AdminRoute>
      </Route>
      <Route path="/admin/users/:id">
        <AdminRoute>
          <AdminUserProfile />
        </AdminRoute>
      </Route>
      <Route path="/admin/privacy-manager">
        <AdminRoute>
          <AdminPrivacyManager />
        </AdminRoute>
      </Route>
      <Route path="/help-center">
        <ProtectedRoute>
          <HelpCenter />
        </ProtectedRoute>
      </Route>
      <Route path="/about-oxio">
        <ProtectedRoute>
          <AboutOxio />
        </ProtectedRoute>
      </Route>
      <Route path="/admin/number-portability">
        <AdminRoute>
          <AdminNumberPortability />
        </AdminRoute>
      </Route>
      <Route path="/admin/check-coverage">
        <AdminRoute>
          <AdminCheckCoverage />
        </AdminRoute>
      </Route>
      <Route path="/admin/imei-search">
        <AdminRoute>
          <AdminImeiSearch />
        </AdminRoute>
      </Route>
      <Route path="/admin/business-planning/new">
        <AdminRoute>
          <AdminBusinessPlanningEditor />
        </AdminRoute>
      </Route>
      <Route path="/admin/business-planning/:id/view">
        <AdminRoute>
          <AdminBusinessPlanningEditor />
        </AdminRoute>
      </Route>
      <Route path="/admin/business-planning/:id">
        <AdminRoute>
          <AdminBusinessPlanningEditor />
        </AdminRoute>
      </Route>
      <Route path="/admin/business-planning">
        <AdminRoute>
          <AdminBusinessPlanning />
        </AdminRoute>
      </Route>
      <Route path="/admin/lawful-intercept">
        <AdminRoute>
          <AdminLawfulIntercept />
        </AdminRoute>
      </Route>
      <Route path="/admin/product-roadmap">
        <AdminRoute>
          <AdminProductRoadmap />
        </AdminRoute>
      </Route>
      <Route path="/admin/sso">
        <OwnerRoute>
          <AdminSsoManagement />
        </OwnerRoute>
      </Route>
      <Route path="/admin/sso-management">
        <OwnerRoute>
          <AdminSsoManagement />
        </OwnerRoute>
      </Route>
      <Route path="/admin/developers">
        <AdminRoute>
          <AdminDevelopers />
        </AdminRoute>
      </Route>
      <Route path="/admin/campaigns">
        <AdminRoute>
          <AdminCampaigns />
        </AdminRoute>
      </Route>
      <Route path="/admin/ota-cell-broadcast">
        <AdminRoute>
          <AdminOtaCellBroadcast />
        </AdminRoute>
      </Route>
      <Route path="/admin/role-management">
        <AdminRoute>
          <AdminRoleManagement />
        </AdminRoute>
      </Route>
      <Route path="/admin/ethos">
        <AdminRoute>
          <AdminEthos />
        </AdminRoute>
      </Route>
      <Route path="/admin/release-gate">
        <OwnerRoute>
          <AdminReleaseGate />
        </OwnerRoute>
      </Route>
      <Route path="/admin/system-configurations">
        <OwnerRoute>
          <AdminSystemConfigurations />
        </OwnerRoute>
      </Route>
      <Route path="/admin/auto-reload-live-test">
        <ProtectedRoute>
          <AdminAutoReloadLiveTest />
        </ProtectedRoute>
      </Route>
      <Route path="/admin/orders">
        <AdminRoute>
          <AdminOrders />
        </AdminRoute>
      </Route>
      <Route path="/admin/media-content">
        <AdminRoute>
          <AdminMediaContent />
        </AdminRoute>
      </Route>
      <Route path="/admin/market-research">
        <AdminRoute>
          <AdminMarketResearch />
        </AdminRoute>
      </Route>
      <Route path="/admin/walkthroughs">
        <AdminRoute>
          <AdminWalkthroughs />
        </AdminRoute>
      </Route>
      <Route path="/admin/lithelp">
        <AdminRoute>
          <AdminLitHelp />
        </AdminRoute>
      </Route>
      <Route path="/media">
        <ProtectedRoute>
          <MediaGallery />
        </ProtectedRoute>
      </Route>
      <Route path="/admin/lifecycle-management">
        <AdminRoute>
          <AdminLifecycleManagement />
        </AdminRoute>
      </Route>
      <Route path="/admin/risk-management">
        <AdminRoute>
          <AdminRiskManagement />
        </AdminRoute>
      </Route>
      <Route path="/admin/cdr-explorer">
        <AdminRoute>
          <AdminCdrExplorer />
        </AdminRoute>
      </Route>
      <Route path="/me">
        <SubscriberRoute>
          <MeHome />
        </SubscriberRoute>
      </Route>
      <Route path="/me/plans">
        <SubscriberRoute>
          <MePlans />
        </SubscriberRoute>
      </Route>
      <Route path="/me/store">
        <SubscriberRoute>
          <MeStore />
        </SubscriberRoute>
      </Route>
      <Route path="/me/esim-checkout/:sessionId">
        <SubscriberRoute>
          <EsimFreeCheckout />
        </SubscriberRoute>
      </Route>
      <Route path="/free-esim/checkout">
        <ProtectedRoute>
          <EsimFreeCheckout />
        </ProtectedRoute>
      </Route>
      <Route path="/me/broadband/availability">
        <SubscriberRoute>
          <BroadbandAvailability />
        </SubscriberRoute>
      </Route>
      <Route path="/me/broadband/device/:id">
        <SubscriberRoute>
          <BroadbandDeviceConfig />
        </SubscriberRoute>
      </Route>
      <Route path="/me/broadband/:id">
        <SubscriberRoute>
          <BroadbandSubscriptionPage />
        </SubscriberRoute>
      </Route>
      <Route path="/me/usage">
        <SubscriberRoute>
          <MeUsage />
        </SubscriberRoute>
      </Route>
      <Route path="/me/network">
        <SubscriberRoute>
          <MeNetwork />
        </SubscriberRoute>
      </Route>
      <Route path="/me/service-tests">
        <TesterRoute>
          <MeServiceTests />
        </TesterRoute>
      </Route>
      <Route path="/me/advanced-routing">
        <Redirect to="/communications-review" replace />
      </Route>
      <Route path="/me/billing">
        <SubscriberRoute>
          <MeBilling />
        </SubscriberRoute>
      </Route>
      <Route path="/me/wallet">
        <SubscriberRoute>
          <MeWallet />
        </SubscriberRoute>
      </Route>
      <Route path="/me/agents">
        <SubscriberRoute>
          <MeAgents />
        </SubscriberRoute>
      </Route>
      <Route path="/me/bitchat">
        <SubscriberRoute>
          <MeBitchat />
        </SubscriberRoute>
      </Route>
      <Route path="/me/notifications"><SubscriberRoute><CustomerInbox /></SubscriberRoute></Route>
      <Route path="/me/support">
        <SubscriberRoute>
          <MeSupport />
        </SubscriberRoute>
      </Route>
      <Route path="/me/settings">
        <SubscriberRoute>
          <MeSettings />
        </SubscriberRoute>
      </Route>
      <Route path="/me/user360">
        <SubscriberRoute>
          <LegacyOverviewRedirect />
        </SubscriberRoute>
      </Route>
      <Route path="/staff/user360/:userId">
        <AgentRoute>
          <StaffUser360 />
        </AgentRoute>
      </Route>
      {/*
        ============================================================
        CURP Self-Service (Task #413)
        ------------------------------------------------------------
        Mexican subscribers (role = "curp") land on /curp and use a
        chat-like CURP + name lookup to see their wireless lines
        (CPNI-masked until acknowledged) and request line
        deactivations. Admin/owner can preview via the role-view
        banner.
        ============================================================
      */}
      <Route path="/curp">
        <CurpRoute>
          <CurpLookup />
        </CurpRoute>
      </Route>
      {/*
        ============================================================
        Partner Portal (Task #193)
        ------------------------------------------------------------
        Wholesale customers (role = "partner") land on /partner and
        access the same eight admin-style pages mounted under
        /partner/*. Server enforces org-scoping; the page components
        are reused as-is so admin/owner can also browse these URLs
        for support purposes.
        ============================================================
      */}
      <Route path="/partner">
        <PartnerRoute>
          <PartnerPortal />
        </PartnerRoute>
      </Route>
      <Route path="/partner/wholesale-contracts">
        <PartnerRoute>
          <AdminWholesaleContracts />
        </PartnerRoute>
      </Route>
      <Route path="/partner/business-planning/new">
        <PartnerRoute>
          <AdminBusinessPlanningEditor />
        </PartnerRoute>
      </Route>
      <Route path="/partner/business-planning/:id/view">
        <PartnerRoute>
          <AdminBusinessPlanningEditor />
        </PartnerRoute>
      </Route>
      <Route path="/partner/business-planning/:id">
        <PartnerRoute>
          <AdminBusinessPlanningEditor />
        </PartnerRoute>
      </Route>
      <Route path="/partner/business-planning">
        <PartnerRoute>
          <AdminBusinessPlanning />
        </PartnerRoute>
      </Route>
      <Route path="/partner/brand-management">
        <PartnerRoute>
          <AdminBrandManagement />
        </PartnerRoute>
      </Route>
      <Route path="/partner/supplier-management">
        <PartnerRoute>
          <AdminSupplierManagement />
        </PartnerRoute>
      </Route>
      <Route path="/partner/payment-methods">
        <PartnerRoute>
          <AdminPaymentMethods />
        </PartnerRoute>
      </Route>
      <Route path="/partner/product-catalog">
        <PartnerRoute>
          <ProductCatalog />
        </PartnerRoute>
      </Route>
      <Route path="/partner/activity-dashboard">
        <PartnerRoute>
          <ActivityDashboard />
        </PartnerRoute>
      </Route>
      <Route path="/partner/help-center">
        <PartnerRoute>
          <HelpCenterPage />
        </PartnerRoute>
      </Route>

      <Route path="*" component={NotFound} />
    </Switch>
  );
}

// After a visitor is bounced to /sign-in from a guarded deep link, RoleRoute
// stashes the intended URL in sessionStorage. Once the visitor is signed in and
// lands back on a landing route (/, /home, /login or the sign-in screens), send
// them on to the originally requested URL so deep links survive the auth
// round-trip. Staff deep-linking into the subscriber portal are put into the
// downgrade-only "View as User" preview server-side (see /api/auth/link).
function PostLoginReturn() {
  const [location, setLocation] = useLocation();
  const { data: user } = useQuery<{ id: string; role: string } | null>({
    queryKey: ["/api/auth/user"],
    retry: false,
  });

  useEffect(() => {
    if (!user) return;
    const landing = location === "/" || location === "/home" || location === "/login" || location.startsWith("/sign-in") || location.startsWith("/sign-up");
    if (!landing) return;
    const target = consumeStashedReturnTo();
    if (target && target !== location) {
      setLocation(target, { replace: true });
    }
  }, [user, location, setLocation]);

  return null;
}

function OperationalShell() {
  return <><PortalSessionSync /><BrandWorkspaceGate>
    <RecoveryModeBanner />
    <PostLoginReturn />
    <RoleViewBanner />
    <SpendingLimitNotification />
    <Router />
    <TaaSHelpPill />
    <WalkthroughHint />
  </BrandWorkspaceGate></>;
}

function ClerkProviderWithRoutes() {
  const [location, setLocation] = useLocation();
  const { resolvedTheme } = useTheme();
  const { t } = useLanguage();

  return (
    <ClerkProvider
      publishableKey={clerkPubKey}
      proxyUrl={clerkProxyUrl}
      appearance={buildClerkAppearance(resolvedTheme)}
      signInUrl={`${basePath}/login`}
      signUpUrl={`${basePath}/signup`}
      signInFallbackRedirectUrl={`${basePath}/`}
      signUpFallbackRedirectUrl={`${basePath}/`}
      afterSignOutUrl={basePath || "/"}
      localization={buildClerkLocalization(t)}
      routerPush={(to) => setLocation(stripBase(to))}
      routerReplace={(to) => setLocation(stripBase(to), { replace: true })}
    >
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <Toaster />
          <AuthBridge>
            {isPublicEntry(location) ? <Router /> :
              location === "/" ? <>
                <Show when="signed-out"><DotEntry /></Show>
                <Show when="signed-in"><OperationalShell /></Show>
              </> : <OperationalShell />}
          </AuthBridge>
        </TooltipProvider>
      </QueryClientProvider>
    </ClerkProvider>
  );
}

function App() {
  return (
    <ThemeProvider>
      <LanguageProvider>
        <WouterRouter base={basePath}>
          <ClerkProviderWithRoutes />
        </WouterRouter>
      </LanguageProvider>
    </ThemeProvider>
  );
}

export default App;
