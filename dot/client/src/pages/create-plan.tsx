import { GLOBAL_PAYG_ID, isDefaultTemplate } from "@shared/global-templates";
import { PaygValidityPanel } from "@/components/plan-wizard/payg-validity";
import { SubscriberPlan, DraftBar, type SubscriberContext } from "@/components/plan-wizard/subscriber-draft";
import { draftChanges } from "@/lib/subscriber-plan-draft";
import StepNavigation from "@/components/plan-wizard/step-navigation";
import Step1PlanInformation from "@/components/plan-wizard/step-1-plan-information";
import Step2PlanDetails from "@/components/plan-wizard/step-2-plan-details";
import Step3Data from "@/components/plan-wizard/step-3-data";
import Step4VoiceSms from "@/components/plan-wizard/step-4-voice-sms";
import Step5Pricing from "@/components/plan-wizard/step-5-pricing";
import Step6Summary from "@/components/plan-wizard/step-6-summary";
import { WizardReadOnlyProvider } from "@/components/plan-wizard/wizard-readonly-context";
import { usePlanWizard, type WizardMode } from "@/hooks/use-plan-wizard";
import { Form } from "@/components/ui/form";
import { useState, useEffect, useCallback, useMemo, useRef, type UIEvent } from "react";
import { ChevronLeft, ChevronRight, Shield, Home, FileText, AlertTriangle, Edit, Package, ArrowLeft } from "lucide-react";
import { cn } from "@/lib/utils";
import { useIsMobile } from "@/hooks/use-mobile";
import {
  createInitialMobileChromeScrollState,
  nextMobileChromeScrollState,
} from "@/lib/mobile-chrome-scroll";
import { SidebarProvider, SidebarTrigger, Sidebar, SidebarContent, SidebarInset, useSidebar } from "@/components/ui/sidebar";
import { Link, useLocation, useSearch } from "wouter";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { useQuery } from "@tanstack/react-query";
import { useToast } from "@/hooks/use-toast";
import { Download } from "lucide-react";
import type { Plan } from "@shared/schema";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";

function countryList(primary: unknown, fallback: unknown): string[] {
  const list = Array.isArray(primary) ? primary : Array.isArray(fallback) ? fallback : [];
  return list.filter((value): value is string => typeof value === "string");
}

function CreatePlanContent({subscriber}: {subscriber?: SubscriberContext}) {
  const searchString = useSearch();
  const searchParams = useMemo(() => new URLSearchParams(searchString), [searchString]);
  const planId = subscriber?.sub.planId ?? searchParams.get("id");
  const templateId = subscriber ? null : searchParams.get("templateId");
  const urlMode = searchParams.get("mode") as WizardMode | null;
  const returnTo = subscriber ? (searchParams.get("from")==="/me/plans" ? "/me/plans" : "/me") : searchParams.get("from");
  const isFromMyPlan = !subscriber && searchParams.get("source") === "myplan";
  const isSubscriberMode = !!subscriber;
  const communicationsScope = subscriber?.line;
  const baseline = useRef<Record<string, unknown> | null>(null);
  const [hasDraft,setHasDraft] = useState(()=>{
    try {return !!subscriber && !!localStorage.getItem(subscriber.key)} catch {return false}
  });
  const [editingDraft,setEditingDraft] = useState(false);
  const initialMode: WizardMode = isSubscriberMode
    ? "edit"
    : urlMode === "view" ? "view" : urlMode === "edit" ? "edit" : "create";
  const wizard = usePlanWizard(initialMode, planId || undefined, isFromMyPlan);
  
  const { data: existingPlan, isLoading: planLoading, isError: planError } = useQuery<Plan>({
    queryKey: subscriber ? ["subscriber-plan",subscriber.key] : [`/api/plans/${planId}`],
    ...(subscriber ? {queryFn: async()=>{
      const response=await fetch(`/api/plans/${encodeURIComponent(planId!)}`,{cache:"no-store"});
      if(!response.ok) throw Error("Plan unavailable");
      return response.json() as Promise<Plan>;
    },gcTime:0, refetchOnWindowFocus:false} : {}),
    enabled: !!planId,
  });

  // A brand-new plan starts from the default template (GLOBAL PAYG). Saved
  // drafts and explicitly chosen templates always win.
  const [startFromDefault] = useState(() =>
    !subscriber && !planId && !templateId && initialMode === "create" &&
    !sessionStorage.getItem("plan_wizard_draft") && !sessionStorage.getItem("edit_template_data"));
  const defaultApplied = useRef(false);
  const { isDirty } = wizard.form.formState;
  const { data: globalTemplates } = useQuery<any[]>({
    queryKey: ["/api/templates/global"],
    enabled: startFromDefault,
  });
  useEffect(() => {
    if (!startFromDefault || defaultApplied.current || !globalTemplates) return;
    defaultApplied.current = true;
    const template = globalTemplates.find(isDefaultTemplate);
    if (!template || isDirty) return;
    const { planData } = template;
    wizard.form.reset({
      ...wizard.form.getValues(),
      ...planData,
      ...(planData.voiceType === "NoVoice" ? { voiceMinutes: "0" } : {}),
      ...(planData.smsType === "NoSMS" ? { smsCount: "0" } : {}),
      templateUid: template.templateUid,
    });
  }, [startFromDefault, globalTemplates, isDirty]);

  const { data: templateData, isLoading: templateLoading } = useQuery<any>({
    queryKey: [`/api/templates/${templateId}`],
    enabled: !!templateId,
  });
  const communicationsStateQuery=useQuery<any>({
    queryKey:["communications-state",subscriber?.key,communicationsScope?.subscriptionId,communicationsScope?.lineId],
    enabled:isSubscriberMode&&!!communicationsScope, retry:false, gcTime:0,
    queryFn:async()=>{const r=await fetch(`/api/v1/me/communications?subscriptionId=${communicationsScope!.subscriptionId}&lineId=${encodeURIComponent(communicationsScope!.lineId)}`,{credentials:"include"});const b=await r.json().catch(()=>({}));if(!r.ok)throw new Error(b?.message||"Could not load communications revision");return b;},
  });

  
  useEffect(() => {
    if (subscriber && (baseline.current || communicationsStateQuery.isLoading)) return;
    if (existingPlan && planId) {
      // Task #330/#331: the coverage/summary maps highlight countries from the
      // form-only `selectedRoamingCountries`/`roamingCoverage` fields. The real
      // `roamingCountries` column stores the chosen specific countries and the
      // `roamingCoverage` column persists the map mode ("allCountries" vs
      // "specificCountries"). Bridge both columns back into the form fields so
      // saved plans restore the right map mode and light up green on reload.
      const savedRoamingCountries = countryList(existingPlan.roamingCountries, "selectedRoamingCountries" in existingPlan ? existingPlan.selectedRoamingCountries : undefined);
      const savedRoamingCoverage = existingPlan.roamingCoverage ?? undefined;
      const planData = {
        ...existingPlan,
        selectedRoamingCountries: savedRoamingCountries,
        // Prefer the persisted mode (handles "allCountries"); fall back to
        // inferring "specificCountries" for legacy plans saved before the
        // roaming_coverage column existed.
        roamingCoverage:
          savedRoamingCoverage ??
          (savedRoamingCountries.length > 0 ? "specificCountries" : undefined),
        price: existingPlan.price?.toString() || "0",
        overageCharges: existingPlan.overageCharges?.toString() || "0",
        voiceOverageRate: existingPlan.voiceOverageRate?.toString() || "0",
        smsOverageRate: existingPlan.smsOverageRate?.toString() || "0",
        iddRate: existingPlan.iddRate?.toString() || "0",
        iddOverageRate: existingPlan.iddOverageRate?.toString() || "0",
        paygTalkRate: existingPlan.paygTalkRate?.toString() || "0",
        paygTextRate: existingPlan.paygTextRate?.toString() || "0",
        paygDataRate: existingPlan.paygDataRate?.toString() || "0",
        dailyDataLimit: existingPlan.dailyDataLimit?.toString() || "0",
        rlhPricePerTimeframe: existingPlan.rlhPricePerTimeframe?.toString() || "0",
        satellitePremiumPrice: existingPlan.satellitePremiumPrice?.toString() || "3",
      };
      if (subscriber) {
        const preferences = communicationsStateQuery.data;
        if (preferences) planData.communicationsRouting={...preferences.plan,defaults:preferences.requested};
        baseline.current = structuredClone(planData);
      }
      wizard.form.reset(planData as any);
      // Sync groupId from existing plan
      if (existingPlan.groupId) {
        wizard.setExternalGroupId(existingPlan.groupId);
      }
      // Existing plans should always open at Summary step (Step 6)
      wizard.goToStep(6);
      wizard.markAsSaved();
    }
  }, [existingPlan, planId, communicationsStateQuery.isLoading]);

  useEffect(() => {
    if (templateData && templateId) {
      // When a template is used, we load its data but keep the mode as 'create'
      // unless specified otherwise.
      const selected = countryList(templateData.planData.selectedRoamingCountries, templateData.planData.roamingCountries);
      const planData = {
        ...templateData.planData,
        selectedRoamingCountries: selected,
        roamingCoverage: templateData.planData.roamingCoverage ?? (selected.length ? "specificCountries" : undefined),
        // Ensure price is a string for the form
        price: templateData.planData.price?.toString() || "0",
        overageCharges: templateData.planData.overageCharges?.toString() || "0",
        voiceOverageRate: templateData.planData.voiceOverageRate?.toString() || "0",
        smsOverageRate: templateData.planData.smsOverageRate?.toString() || "0",
        iddRate: templateData.planData.iddRate?.toString() || "0",
        iddOverageRate: templateData.planData.iddOverageRate?.toString() || "0",
        paygTalkRate: templateData.planData.paygTalkRate?.toString() || "0",
        paygTextRate: templateData.planData.paygTextRate?.toString() || "0",
        paygDataRate: templateData.planData.paygDataRate?.toString() || "0",
        dailyDataLimit: templateData.planData.dailyDataLimit?.toString() || "0",
        rlhPricePerTimeframe: templateData.planData.rlhPricePerTimeframe?.toString() || "0",
        satellitePremiumPrice: templateData.planData.satellitePremiumPrice?.toString() || "3",
      };
      
      wizard.form.reset(planData);
      // Sync groupId from template if exists
      if (templateData.planData?.groupId) {
        wizard.setExternalGroupId(templateData.planData.groupId);
      }
      // Open on summary page for existing template (Step 6)
      wizard.goToStep(6);
    }
  }, [templateData, templateId]);
  
  const isMobile = useIsMobile();
  const { toast } = useToast();
  const [isCollapsed, setIsCollapsed] = useState(false);
  const [isMobileChromeCollapsed, setIsMobileChromeCollapsed] = useState(false);
  const [showUnsavedDialog, setShowUnsavedDialog] = useState(false);
  const [pendingNavigation, setPendingNavigation] = useState<string | null>(null);
  const [isDownloadingFcc, setIsDownloadingFcc] = useState(false);
  const mainScrollRef = useRef<HTMLDivElement | null>(null);
  const mobileScrollStateRef = useRef(createInitialMobileChromeScrollState());
  const [, setLocation] = useLocation();

  // Reuse the existing GET /api/plans/:id/fcc-label endpoint so admins can grab
  // the Broadband Facts label without leaving the plan view/edit page.
  const handleDownloadFccLabel = useCallback(async () => {
    if (!planId) return;
    setIsDownloadingFcc(true);
    try {
      const response = await fetch(`/api/plans/${planId}/fcc-label`);
      if (!response.ok) {
        throw new Error("Failed to generate FCC label");
      }

      const blob = await response.blob();
      const url = window.URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `FCC-Broadband-Facts-${existingPlan?.name || "Plan"}.pdf`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.URL.revokeObjectURL(url);

      toast({
        title: "FCC Label Downloaded",
        description: "Broadband Facts label has been downloaded successfully.",
      });
    } catch (error) {
      console.error("Error downloading FCC label:", error);
      toast({
        title: "Error",
        description: "Failed to download FCC Broadband Facts label.",
        variant: "destructive",
      });
    } finally {
      setIsDownloadingFcc(false);
    }
  }, [planId, existingPlan?.name, toast]);

  // Set collapsed state based on screen size on initial load
  useEffect(() => {
    if (isMobile !== undefined) {
      setIsCollapsed(isMobile);
    }
  }, [isMobile]);

  // Expand mobile header chrome and reset scroll tracking on step or viewport changes
  useEffect(() => {
    mobileScrollStateRef.current = createInitialMobileChromeScrollState();
    setIsMobileChromeCollapsed(false);
    if (mainScrollRef.current) {
      mainScrollRef.current.scrollTop = 0;
    }
  }, [isMobile, wizard.currentStep]);

  const handleMainScroll = useCallback(
    (event: UIEvent<HTMLElement>) => {
      if (!isMobile) return;
      const target = event.currentTarget;
      const nextState = nextMobileChromeScrollState(mobileScrollStateRef.current, {
        scrollTop: target.scrollTop,
        scrollHeight: target.scrollHeight,
        clientHeight: target.clientHeight,
        nowMs: Date.now(),
      });
      mobileScrollStateRef.current = nextState;
      setIsMobileChromeCollapsed((prev) =>
        prev === nextState.collapsed ? prev : nextState.collapsed,
      );
    },
    [isMobile],
  );
  const { setOpen, open } = useSidebar();

  useEffect(() => {
    if (!subscriber || !wizard.hasUnsavedChanges) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [isSubscriberMode, wizard.hasUnsavedChanges]);

  // Handle navigation with unsaved changes check
  const handleNavigation = useCallback((targetPath: string) => {
    // Only show warning if in edit/create mode AND has unsaved changes
    if (wizard.mode !== "view" && wizard.hasUnsavedChanges) {
      setPendingNavigation(targetPath);
      setShowUnsavedDialog(true);
    } else {
      setLocation(targetPath);
    }
  }, [wizard.mode, wizard.hasUnsavedChanges, setLocation]);

  // Confirm leaving without saving
  const handleConfirmLeave = useCallback(() => {
    if (pendingNavigation) {
      setLocation(pendingNavigation);
    }
    setShowUnsavedDialog(false);
    setPendingNavigation(null);
  }, [pendingNavigation, setLocation]);

  function saveSubscriberDraft() {
    if (!subscriber || !baseline.current) return false;
    try {
      if (!editingDraft && localStorage.getItem(subscriber.key) && !window.confirm("Replace the saved draft for this subscription?")) return false;
      const changes=draftChanges(baseline.current,wizard.form.getValues());
      localStorage.setItem(subscriber.key,JSON.stringify({changes}));
      wizard.markAsSaved();
      setHasDraft(true);
      setEditingDraft(true);
      toast({title:"Draft saved in this browser",description:"Your subscription hasn’t changed."});
      return true;
    } catch {
      toast({title:"Could not save the draft",description:"Check browser storage and try again.",variant:"destructive"});
      return false;
    }
  }

  function openDraft() {
    if(!subscriber || !baseline.current) return;
    try {
      const {changes}=JSON.parse(localStorage.getItem(subscriber.key) || "null");
      if(!changes || typeof changes!=="object" || Array.isArray(changes)) throw Error();
      wizard.form.reset({...baseline.current,...draftChanges({},changes)} as any);
      wizard.markAsSaved();
      setEditingDraft(true);
    } catch {
      toast({title:"Could not open this draft",variant:"destructive"});
    }
  }

  // Save and leave
  const handleSaveAndLeave = useCallback(async () => {
    try {
      if (subscriber) {
        if (!saveSubscriberDraft()) return;
      } else if (wizard.isMyPlanEdit) {
        await wizard.forkAndSave();
      } else {
        await wizard.saveCurrentDraft();
      }
      if (pendingNavigation) {
        setLocation(pendingNavigation);
      }
    } catch (error) {
      // Error already handled by saveDraft/forkAndSave
    }
    setShowUnsavedDialog(false);
    setPendingNavigation(null);
  }, [wizard, pendingNavigation, setLocation,subscriber,editingDraft]);

  // Cancel navigation
  const handleCancelNavigation = useCallback(() => {
    setShowUnsavedDialog(false);
    setPendingNavigation(null);
  }, []);

  const fixedPayg = !subscriber && (existingPlan?.id === GLOBAL_PAYG_ID || !!(templateData && isDefaultTemplate(templateData)));
  const renderCurrentStep = () => {
    switch (wizard.currentStep) {
      case 1:
        return <Step1PlanInformation />;
      case 2:
        return <Step2PlanDetails fixedPayg={fixedPayg} />;
      case 3:
        return <Step3Data />;
      case 4:
        return <Step4VoiceSms />;
      case 5:
        return <Step5Pricing />;
      case 6:
        return <Step6Summary 
          onEditStep={wizard.isMyPlanEdit && wizard.mode === "view" ? wizard.startEditingInPlace : wizard.goToStep}
          onForkAndSave={wizard.isMyPlanEdit ? wizard.forkAndSave : undefined}
          isMyPlanEdit={wizard.isMyPlanEdit}
          hasUnsavedChanges={wizard.hasUnsavedChanges}
          subscriberMode={isSubscriberMode}
        />;
      default:
        return <Step1PlanInformation />;
    }
  };

  const toggleCollapse = () => {
    setIsCollapsed(!isCollapsed);
  };

  const handleLeftSideClick = () => {
    if (!open) {
      setOpen(true);
    }
  };

  const handleRightSideClick = () => {
    if (open) {
      setOpen(false);
    }
  };

  if (subscriber && (planError || (!planLoading && !existingPlan))) return <div className="p-6">Could not load this subscription’s plan. <Button onClick={()=>location.reload()}>Retry</Button></div>;
  if (planLoading || templateLoading || (subscriber && communicationsStateQuery.isLoading)) {
    return (
      <div className="flex h-screen w-full items-center justify-center bg-muted">
        <div className="text-center">
          <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-600 mx-auto mb-4"></div>
          <p className="text-muted-foreground">private network</p>
        </div>
      </div>
    );
  }

  const headerSection = (
    <div
      data-testid="plan-wizard-header"
      className={cn(
        "flex items-center justify-between p-3 border-b border-border bg-background z-10",
        !isMobile && "sticky top-0",
      )}
    >
      {(!isCollapsed || isMobile) && (
        <div className={cn("flex flex-col min-w-0", isMobile && "flex-1")}>
          <h1 className={cn("text-xl font-semibold text-foreground", isMobile && "text-base")}>
            {subscriber ? (editingDraft ? "Edit draft" : "Explore my plan") : wizard.mode === "view" ? "View Plan" : wizard.mode === "edit" ? "Edit Plan" : "Create Plan"}
          </h1>
          <div className="flex items-center gap-2 mt-1 flex-wrap">
            <FileText className="w-3 h-3 text-muted-foreground" />
            <Badge 
              variant={wizard.getDisplayPlanId() === "New" ? "secondary" : "outline"}
              className="text-xs font-mono"
            >
              {subscriber ? subscriber.sub.planName || existingPlan?.name : wizard.getDisplayPlanId()}
            </Badge>
            {!subscriber && wizard.groupId && (
              <Badge variant="outline" className="text-xs font-mono bg-purple-50 text-purple-700 border-purple-200 dark:bg-transparent dark:text-purple-300 dark:border-purple-800">
                {wizard.groupId}
              </Badge>
            )}
            {wizard.hasUnsavedChanges && wizard.mode !== "view" && (
              <Badge variant="destructive" className="text-xs">
                Unsaved
              </Badge>
            )}
            {wizard.mode === "view" && (
              <Button 
                size="sm" 
                variant="outline" 
                onClick={wizard.isMyPlanEdit ? () => wizard.startEditingInPlace() : wizard.startEditing}
                className="h-6 text-xs"
              >
                <Edit className="h-3 w-3 mr-1" />
                Edit
              </Button>
            )}
          </div>
        </div>
      )}
      {!isMobile && (
        <button
          onClick={toggleCollapse}
          className="p-1 rounded-md hover:bg-muted transition-colors"
          aria-label={isCollapsed ? "Expand sidebar" : "Collapse sidebar"}
        >
          {isCollapsed ? (
            <ChevronRight className="w-5 h-5 text-muted-foreground" />
          ) : (
            <ChevronLeft className="w-5 h-5 text-muted-foreground" />
          )}
        </button>
      )}
    </div>
  );

  const stepNavigationSection = (
    <StepNavigation 
      subscriberDraft={isSubscriberMode}
      currentStep={wizard.currentStep}
      completedSteps={wizard.completedSteps}
      onStepClick={wizard.goToStep}
      isCollapsed={isCollapsed}
      isMobile={isMobile}
      onNavigate={handleNavigation}
    />
  );

  const quickLinksSection = (
    <div
      data-testid="plan-wizard-quick-links"
      className={cn(
        "mt-auto pt-4 border-t border-border",
        isCollapsed ? "px-1" : "px-2 pb-4",
        isMobile && "mt-0 grid grid-flow-col auto-cols-fr items-center gap-1 border-t-0 border-b border-border px-2 py-1.5"
      )}
    >
      {returnTo && (
        <Button 
          variant="ghost" 
          className={cn(
            "w-full justify-start text-muted-foreground hover:text-foreground hover:bg-muted mb-1",
            isCollapsed && "justify-center px-0",
            isMobile && "mb-0 justify-center px-0"
          )}
          aria-label="Back"
          onClick={() => handleNavigation(returnTo)}
        >
          <ArrowLeft className={cn("h-5 w-5", !isCollapsed && "mr-2")} />
          {!isCollapsed && <span>Back</span>}
        </Button>
      )}
      {planId && (
        <Button
          variant="ghost"
          className={cn(
            "w-full justify-start text-muted-foreground hover:text-foreground hover:bg-muted mb-1",
            isCollapsed && "justify-center px-0",
            isMobile && "mb-0 justify-center px-0"
          )}
          onClick={handleDownloadFccLabel}
          disabled={isDownloadingFcc}
          title="Download FCC Broadband Facts label"
          aria-label="Download FCC Broadband Facts label"
          data-testid="button-download-fcc-label"
        >
          <Download className={cn("h-5 w-5", !isCollapsed && "mr-2")} />
          {!isCollapsed && (
            <span>{isDownloadingFcc ? "Downloading..." : "Download FCC Label"}</span>
          )}
        </Button>
      )}
      <Button 
        variant="ghost" 
        className={cn(
          "w-full justify-start text-muted-foreground hover:text-foreground hover:bg-muted mb-1",
          isCollapsed && "justify-center px-0",
          isMobile && "mb-0 justify-center px-0"
        )}
        aria-label="Product Catalog"
        onClick={() => handleNavigation("/product-catalog")}
      >
        <Package className={cn("h-5 w-5", !isCollapsed && "mr-2")} />
        {!isCollapsed && <span>Product Catalog</span>}
      </Button>
      {!subscriber && <Button
        variant="ghost" 
        className={cn(
          "w-full justify-start text-muted-foreground hover:text-foreground hover:bg-muted mb-1",
          isCollapsed && "justify-center px-0",
          isMobile && "mb-0 justify-center px-0"
        )}
        aria-label="Admin Dashboard"
        onClick={() => handleNavigation("/admin")}
      >
        <Shield className={cn("h-5 w-5", !isCollapsed && "mr-2")} />
        {!isCollapsed && <span>Admin Dashboard</span>}
      </Button>}
      <Button 
        variant="ghost" 
        className={cn(
          "w-full justify-start text-muted-foreground hover:text-foreground hover:bg-muted",
          isCollapsed && "justify-center px-0",
          isMobile && "mb-0 justify-center px-0"
        )}
        aria-label="Home"
        onClick={() => handleNavigation("/")}
      >
        <Home className={cn("h-5 w-5", !isCollapsed && "mr-2")} />
        {!isCollapsed && <span>Home</span>}
      </Button>
    </div>
  );

  return (
    <div className={cn("flex h-screen w-full", isMobile && "flex-col")}>
      {/* Sidebar Navigation */}
      <div 
        className={cn(
          "bg-background border-r border-border flex-shrink-0 transition-all duration-300 ease-in-out",
          isMobile
            ? "w-full border-r-0 border-b"
            : isCollapsed ? "w-[60px]" : "w-72"
        )}
      >
        {isMobile ? (
          <>
            <div
              data-testid="plan-wizard-mobile-collapsible"
              data-collapsed={isMobileChromeCollapsed ? "true" : "false"}
              aria-hidden={isMobileChromeCollapsed}
              className={cn(
                "grid transition-[grid-template-rows,opacity] duration-200 ease-out",
                isMobileChromeCollapsed
                  ? "grid-rows-[0fr] opacity-0 pointer-events-none"
                  : "grid-rows-[1fr] opacity-100",
              )}
            >
              <div className="overflow-hidden min-h-0">
                {headerSection}
                {quickLinksSection}
              </div>
            </div>
            <div
              data-testid="plan-wizard-mobile-steps"
              className="px-2 py-2 bg-background"
            >
              {stepNavigationSection}
            </div>
          </>
        ) : (
          <>
            {headerSection}
            <div className="p-2 flex-1 flex flex-col min-h-0">
              <div className="flex-1 flex flex-col">
                {stepNavigationSection}
              </div>
              {quickLinksSection}
            </div>
          </>
        )}
      </div>

      {/* Main Content Area */}
      <SidebarInset
        ref={mainScrollRef}
        onScroll={handleMainScroll}
        className={cn(
          "relative flex-1 overflow-y-auto",
          isMobile && "min-h-0 min-w-0"
        )}
      >
        {/* Left click area for expanding menu */}
        {!isMobile && <div
          className="absolute left-0 top-0 z-20 h-full w-12 cursor-pointer"
          onClick={handleLeftSideClick}
          style={{ pointerEvents: open ? 'none' : 'auto' }}
        />}

        {/* Right click area for minimizing menu */}
        {!isMobile && <div
          className="absolute right-0 top-0 z-20 h-full w-12 cursor-pointer"
          onClick={handleRightSideClick}
          style={{ pointerEvents: open ? 'auto' : 'none' }}
        />}

        <div className={cn(
          "w-full max-w-4xl mx-auto transition-all duration-300",
          isMobile ? "p-4" : isCollapsed ? "p-4 pl-6" : "p-8"
        )}>
          {subscriber && <DraftBar context={subscriber} dirty={wizard.hasUnsavedChanges} save={saveSubscriberDraft}
            open={openDraft} hasDraft={hasDraft && !editingDraft} navigate={handleNavigation} values={()=>wizard.form.getValues()}
            warning={communicationsStateQuery.isError ? "Line preferences unavailable. Showing plan defaults." : undefined} />}
          <Form {...wizard.form}>
            <WizardReadOnlyProvider subscriberMode={isSubscriberMode} draftStep={subscriber ? wizard.goToStep : undefined}>
              <div className={cn("w-full max-w-4xl mx-auto", isMobile && "min-w-0")}>
                {fixedPayg && wizard.currentStep === 6 && (
                    <PaygValidityPanel details={false} openDetails={() => wizard.goToStep(2)} />
                  )}
                {renderCurrentStep()}
              </div>
            </WizardReadOnlyProvider>
          </Form>
        </div>
      </SidebarInset>

      {/* Unsaved Changes Dialog */}
      <AlertDialog open={showUnsavedDialog} onOpenChange={setShowUnsavedDialog}>
        <AlertDialogContent className="w-[calc(100vw-2rem)] min-w-0 sm:w-full sm:min-w-[500px]">
          <AlertDialogHeader>
            <AlertDialogTitle className="flex items-center gap-2">
              <AlertTriangle className="w-5 h-5 text-amber-500" />
              Unsaved Changes
            </AlertDialogTitle>
            <AlertDialogDescription>
              You have unsaved changes to this plan. Would you like to save your changes before leaving?
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="flex gap-2">
            <AlertDialogCancel onClick={handleCancelNavigation}>
              Stay Here
            </AlertDialogCancel>
            <Button 
              variant="outline" 
              onClick={handleConfirmLeave}
              className="border-red-200 text-red-600 hover:bg-red-50 dark:border-red-800 dark:text-red-400 dark:hover:bg-red-950/40"
            >
              Leave Without Saving
            </Button>
            <AlertDialogAction onClick={handleSaveAndLeave} disabled={wizard.isCreating}>
              {wizard.isCreating ? "Saving..." : "Save & Leave"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

export default function CreatePlan() {
  const source = new URLSearchParams(useSearch()).get("source");
  const user = useQuery<{role:string}>({queryKey:["/api/auth/user"]});
  if (!user.data) return <div className="p-6">{user.isLoading ? "Loading your plan…" : "Sign in to view your plan."}</div>;
  const subscriberMode = source === "subscriber" || ["user", "tester"].includes(user.data.role);
  return (
    <SidebarProvider>
      {subscriberMode ? <SubscriberPlan>{context=><CreatePlanContent key={context.key} subscriber={context}/>}</SubscriberPlan> : <CreatePlanContent />}
    </SidebarProvider>
  );
}
