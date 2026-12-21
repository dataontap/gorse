import { useState, useCallback, useEffect } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { insertPlanSchema, type InsertPlan } from "@shared/schema";
import { z } from "zod";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { apiRequest } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { planCommunicationsSchema } from "@shared/communications-policy";

export type WizardMode = "create" | "edit" | "view";

// Extended schema for form that includes webhooks for UI purposes
const formSchema = insertPlanSchema.extend({
  webhooks: z.array(z.object({
    eventType: z.string(),
    eventSubtype: z.string().optional(),
    url: z.string(),
    description: z.string().optional(),
    isActive: z.boolean(),
    planId: z.string().optional(),
  })).default([]),
  communicationsRouting: planCommunicationsSchema.default({})
});

type FormData = z.infer<typeof formSchema>;

const defaultValues: Partial<FormData> = {
  communicationsRouting: planCommunicationsSchema.parse({}),
  name: "",
  description: "",
  // Task #231: default new plans to wireless. Wizard step 1 lets admins
  // flip to broadband, which reveals the home-internet specific fields.
  serviceType: "wireless",
  downloadMbps: null,
  uploadMbps: null,
  contractTermMonths: null,
  // Task #136 — owning brand. Optional for legacy/admin plans, but when
  // set the Service Profile picker is restricted to that brand's
  // contract-permitted profiles.
  brandId: null,
  serviceProfileId: "",
  eligibility: "Individual",
  externalSku: "",
  country: ["United States"],
  fccUniquePlanId: "",
  planClass: "Base",
  recurrence: "Subscription", 
  duration: "CalendarMonth",
  enableRoaming: false,
  gracePeriodType: "1Day",
  customGracePeriod: null,
  webhookUrl: "",
  graceActions: [],
  expiryActions: [],
  generalDataAmount: "30",
  generalDataUnit: "GB",
  enableHotspot: false,
  enableDataSharing: false,
  fupThreshold: null,
  fupSpeed: "256Kbps",
  dailyDataLimit: "",
  overageCharges: "0.10",
  dataBlocks: [],
  trafficLabels: [],
  voiceType: "Custom",
  voiceMinutes: "10000",
  voiceOverageRate: "0.15",
  voiceFupThreshold: null,
  voiceFupAction: "Throttle",
  markVoiceUnlimited: false,
  smsType: "Custom",
  smsCount: "10000",
  smsOverageRate: "0.05",
  markSmsUnlimited: false,
  fixedTermCycles: 0,
  fixedTermDuration: "none",
  enableIdd: false,
  iddZones: [],
  iddRate: "0.25",
  iddMinutes: null,
  iddOverageRate: "0.50",
  roamingType: "None",
  roamingCountries: [],
  roamingNetworks: [],
  roamingHotspot: false,
  roamingFup: null,
  rlhUsageTimeframe: "24h",
  rlhTrackTalkUsage: false,
  rlhTrackTextUsage: false,
  rlhTrackDataUsage: false,
  rlhWebhookUrl: "",
  paygCopyTalk: false,
  paygCopyText: false,
  paygCopyData: false,
  paygTalkRate: "0.25",
  paygTextRate: "0.10",
  paygDataRate: "0.05",
  shortcode611: "1111111111",
  shortcode611Enabled: true,
  shortcode611Endpoint: "msisdn",
  shortcode411: "",
  shortcode411Enabled: false,
  shortcode411Endpoint: "msisdn",
  shortcode311: "",
  shortcode311Enabled: false,
  shortcode311Endpoint: "msisdn",
  shortcode988: "",
  shortcode988Enabled: false,
  shortcode988Endpoint: "msisdn",
  // Advanced Voice Services defaults
  enableAdvancedCallRouting: false,
  enableAdvancedMessageRouting: false,
  enableHuntGroup: false,
  huntGroupDestinations: [],
  huntGroupFallbackToAgent: true,
  enableAiVoiceAgent: false,
  aiVoiceAgentTrigger: "unanswered",
  aiVoiceAgentGreeting: "Hello! Thank you for calling. How can I assist you today?",
  aiVoiceAgentLanguage: "en-US",
  aiVoiceAgentTone: "professional",
  aiVoiceAgentInstructions: "",
  enableVoiceClone: false,
  voiceCloneId: "",
  voiceCloneName: "",
  voiceCloneStatus: "pending",
  qciPriority: 9,
  networkSlice: "",
  networkSliceId: null,
  apnConfig: "",
  price: "30.00",
  currency: "USD",
  taxIncluded: false,
  dataTaxPercent: 40,
  accessTaxPercent: 30,
  voiceTaxPercent: 15,
  smsTaxPercent: 10,
  iddTaxPercent: 5,
  dataArpuPercent: 0,
  accessArpuPercent: 0,
  voiceArpuPercent: 0,
  ildVoiceArpuPercent: 0,
  smsArpuPercent: 0,
  taxEstimationState: "",
  channels: ["BrandAPI"],
  billOn: "PlanActivation",
  billTo: "Customer",
  kycRequired: false,
  kycRealNameRequired: false,
  kycVerifiedIdRequired: false,
  kycVerifiedAddressRequired: false,
  deploymentType: "NewUsers",
  scheduledDate: "",
  status: "draft",
  sendWelcomeSmsOnFirstAttach: false,
  welcomeSmsOnFirstAttachMessage: "Welcome to your mobile service! Your plan is now active.",
  // SIM Profile Assignment
  simProfileId: null,
  // Network Steering
  networkSteeringConfig: {},
  // Webhooks will be handled separately but included in form for UI
  webhooks: [],
};

// Captive portal policy is brand/environment scoped. Older drafts could contain
// these UI-only fields; never persist an accidental per-plan override.
function withoutCaptivePortalOverrides<T extends Record<string, unknown>>(data: T): T {
  const { captivePortalAction: _action, captivePortalUrl: _url, ...clean } = data;
  return clean as T;
}

// Generate or retrieve session-persistent UID
function getSessionUid(): string {
  const SESSION_UID_KEY = 'plan_session_uid';
  let sessionUid = sessionStorage.getItem(SESSION_UID_KEY);
  
  if (!sessionUid) {
    // Generate new UUID v4 format
    sessionUid = crypto.randomUUID();
    sessionStorage.setItem(SESSION_UID_KEY, sessionUid);
  }
  
  return sessionUid;
}

// Clear session UID on checkout
export function clearSessionUid() {
  sessionStorage.removeItem('plan_session_uid');
}

// Generate a new plan identifier
function generatePlanIdentifier(): string {
  const timestamp = Date.now().toString(36).toUpperCase();
  const random = Math.random().toString(36).substring(2, 6).toUpperCase();
  return `PLAN-${timestamp}-${random}`;
}

// Generate a new group identifier for shared/pooled plans
function generateGroupId(): string {
  const timestamp = Date.now().toString(36).toUpperCase();
  const random = Math.random().toString(36).substring(2, 6).toUpperCase();
  return `GRP-${timestamp}-${random}`;
}

// Session storage key for plan draft
const PLAN_DRAFT_KEY = 'plan_wizard_draft';

export function usePlanWizard(initialMode: WizardMode = "create", existingPlanId?: string, initialIsMyPlan: boolean = false) {
  const [currentStep, setCurrentStep] = useState(1);
  const [completedSteps, setCompletedSteps] = useState<number[]>([]);
  const [sessionUid, setSessionUid] = useState(() => getSessionUid());
  const [mode, setMode] = useState<WizardMode>(initialMode);
  const [planIdentifier, setPlanIdentifier] = useState<string | null>(null);
  const [groupId, setGroupId] = useState<string | null>(null);
  const [originalPlanId, setOriginalPlanId] = useState<string | null>(existingPlanId || null);
  const [hasUnsavedChanges, setHasUnsavedChanges] = useState(false);
  const [lastSavedData, setLastSavedData] = useState<string | null>(null);
  const { toast } = useToast();
  const queryClient = useQueryClient();

  // Load draft from session storage on mount (only in create mode)
  const loadedDraft = (() => {
    if (initialMode === "create" && typeof window !== 'undefined') {
      const saved = sessionStorage.getItem(PLAN_DRAFT_KEY);
      if (saved) {
        try {
          return JSON.parse(saved);
        } catch {
          return null;
        }
      }
    }
    return null;
  })();

  const form = useForm<FormData>({
    resolver: zodResolver(formSchema),
    defaultValues: loadedDraft?.formData || {
      ...defaultValues,
      generalDataAmount: "30",
      voiceMinutes: "10000",
      smsCount: "10000",
      price: "30.00",
    },
    mode: "onChange",
  });

  // Restore state from draft (including description)
  useEffect(() => {
    if (loadedDraft && initialMode === "create") {
      setCurrentStep(loadedDraft.currentStep || 1);
      setCompletedSteps(loadedDraft.completedSteps || []);
      setPlanIdentifier(loadedDraft.planIdentifier || null);
      setGroupId(loadedDraft.groupId || null);
      
      // Explicitly reset form with draft data to ensure all fields (like description) are updated
      if (loadedDraft.formData) {
        form.reset(withoutCaptivePortalOverrides(loadedDraft.formData));
      }
    }
  }, [initialMode]);

  // Track form changes for dirty state detection (only in edit mode)
  useEffect(() => {
    if (mode === "view") {
      setHasUnsavedChanges(false);
      return;
    }
    
    const subscription = form.watch((value) => {
      const currentData = JSON.stringify(value);
      if (lastSavedData !== null && currentData !== lastSavedData) {
        setHasUnsavedChanges(true);
      }
    });
    
    return () => subscription.unsubscribe();
  }, [form, lastSavedData, mode]);

  // Initialize plan identifier based on mode
  useEffect(() => {
    if (mode === "create" && !planIdentifier) {
      // For new plans, generate a new identifier when first change is made
      // Will be set to "New" until saved
    } else if (mode === "view" && existingPlanId) {
      // In view mode, use the existing plan identifier
      setPlanIdentifier(existingPlanId);
    }
  }, [mode, existingPlanId, planIdentifier]);

  // Auto-generate groupId when eligibility is "Shared" or "Pooled"
  useEffect(() => {
    const subscription = form.watch((value, { name }) => {
      if (name === "eligibility") {
        const eligibility = value.eligibility;
        if ((eligibility === "Shared" || eligibility === "Pooled") && !groupId) {
          setGroupId(generateGroupId());
        } else if (eligibility !== "Shared" && eligibility !== "Pooled") {
          setGroupId(null);
        }
      }
    });
    return () => subscription.unsubscribe();
  }, [form, groupId]);

  // Function to set groupId from external source (e.g., when loading existing plan)
  const setExternalGroupId = useCallback((id: string | null) => {
    setGroupId(id);
  }, []);

  // Save draft to session storage when form changes (debounced)
  const saveDraftToSession = useCallback(() => {
    if (mode !== "create") return;
    const draft = {
      formData: withoutCaptivePortalOverrides(form.getValues() as Record<string, unknown>),
      currentStep,
      completedSteps,
      planIdentifier,
      groupId,
      sessionUid,
      savedAt: new Date().toISOString(),
    };
    sessionStorage.setItem(PLAN_DRAFT_KEY, JSON.stringify(draft));
  }, [form, currentStep, completedSteps, planIdentifier, groupId, sessionUid, mode]);

  // Auto-save draft to session on form changes
  useEffect(() => {
    if (mode !== "create") return;
    const subscription = form.watch(() => {
      saveDraftToSession();
    });
    return () => subscription.unsubscribe();
  }, [form, saveDraftToSession, mode]);

  // Clear draft from session storage
  const clearDraft = useCallback(() => {
    sessionStorage.removeItem(PLAN_DRAFT_KEY);
  }, []);

  // Mark the initial state as "saved" once data is loaded
  const markAsSaved = useCallback(() => {
    const currentData = JSON.stringify(form.getValues());
    setLastSavedData(currentData);
    setHasUnsavedChanges(false);
  }, [form]);

  // Initialize saved state on mount for create mode
  useEffect(() => {
    if (mode === "create" && lastSavedData === null) {
      markAsSaved();
    }
  }, [mode, lastSavedData, markAsSaved]);

  const createPlanMutation = useMutation({
    mutationFn: async (data: Omit<FormData, 'webhooks'>) => {
      // Task #330: `selectedRoamingCountries`/`roamingCoverage` are form-only
      // fields the coverage map reads, but they aren't real columns so the
      // server drops them. Mirror the chosen specific countries into the real
      // `roamingCountries` column so saved plans light up green on reload.
      const payload: any = { ...data };
      if (payload.roamingCoverage === "specificCountries") {
        payload.roamingCountries = payload.selectedRoamingCountries || [];
      }
      // Don't include webhooks in plan creation - handle separately
      const response = await apiRequest("POST", "/api/plans", { ...payload, sessionUid });
      const plan = await response.json();
      return plan;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/plans"] });
      toast({
        title: "Plan Created",
        description: "Your plan has been saved successfully.",
      });
    },
    onError: (error: unknown) => {
      console.error('Plan creation error:', error);
      // Surface server-provided reasons (e.g. brand/service-profile contract
      // violations) so users understand exactly why the save was rejected
      // instead of only seeing a generic toast. apiRequest() already throws
      // an Error whose message is the server's `message` or `error` field.
      const reason = error instanceof Error && error.message
        ? error.message
        : "Failed to create plan. Please try again.";
      toast({
        title: "Error",
        description: reason,
        variant: "destructive",
      });
    },
  });

  const deployPlanMutation = useMutation({
    mutationFn: async (planId: string) => {
      const response = await apiRequest("POST", `/api/plans/${planId}/deploy`);
      return response.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/plans"] });
      toast({
        title: "Plan Deployed",
        description: "Your plan has been deployed successfully.",
      });
    },
    onError: () => {
      toast({
        title: "Error", 
        description: "Failed to deploy plan. Please try again.",
        variant: "destructive",
      });
    },
  });

  const nextStep = useCallback(() => {
    if (currentStep < 6) {
      setCompletedSteps(prev => [...prev.filter(s => s !== currentStep), currentStep]);
      setCurrentStep(prev => prev + 1);
    }
  }, [currentStep]);

  const prevStep = useCallback(() => {
    if (currentStep > 1) {
      setCurrentStep(prev => prev - 1);
    }
  }, [currentStep]);

  const goToStep = useCallback((step: number) => {
    if (step >= 1 && step <= 6) {
      setCurrentStep(step);
    }
  }, []);

  const saveDraft = useCallback(async () => {
    const data = form.getValues();
    data.status = "draft";
    
    // Generate plan identifier if not exists (fork scenario)
    const newPlanIdentifier = planIdentifier || generatePlanIdentifier();
    
    // Preserve existing groupId from form data, or use state, or auto-generate for shared/pooled plans
    const eligibility = data.eligibility;
    let finalGroupId = (data as any).groupId || groupId;
    if ((eligibility === "Shared" || eligibility === "Pooled") && !finalGroupId) {
      finalGroupId = generateGroupId();
      setGroupId(finalGroupId);
    } else if (eligibility !== "Shared" && eligibility !== "Pooled") {
      finalGroupId = null;
    }
    
    // Create a clean copy for API submission
    const cleanData = withoutCaptivePortalOverrides({ ...data } as Record<string, unknown>);
    
    const result = await createPlanMutation.mutateAsync({
      ...cleanData,
      planIdentifier: newPlanIdentifier,
      groupId: finalGroupId || undefined,
      parentPlanId: originalPlanId || undefined,
      version: 1,
    } as any);
    
    // Update state after successful save
    setPlanIdentifier(newPlanIdentifier);
    if (finalGroupId) setGroupId(finalGroupId);
    markAsSaved();
    
    return result;
  }, [form, createPlanMutation, planIdentifier, groupId, originalPlanId, markAsSaved]);

  const saveCurrentDraft = useCallback(async () => {
    const validationPassed = await form.trigger();
    if (!validationPassed) {
      return saveDraft();
    }
    try {
      return await saveDraft();
    } catch (error) {
      return saveDraft();
    }
  }, [form, saveDraft]);

  const forkAndSave = useCallback(async () => {
    const data = form.getValues();
    data.status = "draft";
    
    const forkedIdentifier = generatePlanIdentifier();
    
    const eligibility = data.eligibility;
    let finalGroupId = (data as any).groupId || groupId;
    if ((eligibility === "Shared" || eligibility === "Pooled") && !finalGroupId) {
      finalGroupId = generateGroupId();
      setGroupId(finalGroupId);
    } else if (eligibility !== "Shared" && eligibility !== "Pooled") {
      finalGroupId = null;
    }
    
    const cleanData = withoutCaptivePortalOverrides({ ...data } as Record<string, unknown>);
    const currentVersion = (data as any).version || 1;
    
    const result = await createPlanMutation.mutateAsync({
      ...cleanData,
      planIdentifier: forkedIdentifier,
      groupId: finalGroupId || undefined,
      parentPlanId: originalPlanId || undefined,
      version: currentVersion + 1,
    } as any);
    
    setPlanIdentifier(forkedIdentifier);
    if (finalGroupId) setGroupId(finalGroupId);
    setIsMyPlanEdit(false);
    setOriginalPlanId(result.id);
    setMode("view");
    markAsSaved();
    
    toast({
      title: "Plan Saved",
      description: "Your changes have been saved as a new plan version.",
    });
    
    return result;
  }, [form, createPlanMutation, groupId, originalPlanId, markAsSaved, toast]);

  const deployPlan = useCallback(async () => {
    try {
      const data = form.getValues();
      
      // Create a clean copy without webhooks (handle separately)
      const { webhooks, ...planData } = data;
      const cleanData = withoutCaptivePortalOverrides(planData as Record<string, unknown>);
      
      // First save the plan as draft without webhooks
      cleanData.status = "draft";
      const plan = await createPlanMutation.mutateAsync(cleanData as Omit<FormData, "webhooks">);
      
      // Now save webhooks with the correct plan ID if any exist
      if (webhooks && webhooks.length > 0) {
        for (const webhook of webhooks) {
          try {
            const webhookData = { ...webhook, planId: plan.id };
            await apiRequest("POST", "/api/webhooks", webhookData);
          } catch (webhookError) {
            console.error('Failed to save webhook:', webhookError);
            // Continue with deployment even if webhook fails
          }
        }
      }
      
      // Then deploy the plan (this changes status to active)
      await deployPlanMutation.mutateAsync(plan.id);
      
      // Clear session UID after successful deployment (checkout)
      clearSessionUid();
      
      // Clear draft from session storage
      sessionStorage.removeItem(PLAN_DRAFT_KEY);
      
      // Generate new UID for next plan
      const newUid = getSessionUid();
      setSessionUid(newUid);
      
      // Reset group ID
      setGroupId(null);
      
      toast({
        title: "Plan Deployed",
        description: "Plan saved and deployed successfully. Session cleared.",
      });
      
      return plan;
    } catch (error) {
      console.error('Deployment error:', error);
      const errorMessage = error instanceof Error ? error.message : "Failed to deploy plan. Please try again.";
      toast({
        title: "Deployment Failed",
        description: errorMessage,
        variant: "destructive",
      });
      throw error;
    }
  }, [form, createPlanMutation, deployPlanMutation, toast]);

  const isStepCompleted = useCallback((step: number) => {
    return completedSteps.includes(step);
  }, [completedSteps]);

  const checkout = useCallback(() => {
    // Clear session UID on checkout
    clearSessionUid();
    
    // Clear draft from session storage
    clearDraft();
    
    // Generate new UID for next plan
    const newUid = getSessionUid();
    setSessionUid(newUid);
    
    // Reset group ID
    setGroupId(null);
    
    toast({
      title: "Checkout Complete",
      description: "Session cleared. You can create a new plan.",
    });
  }, [toast, clearDraft]);

  const [isMyPlanEdit, setIsMyPlanEdit] = useState(initialIsMyPlan);

  const startEditing = useCallback(() => {
    if (mode === "view") {
      setMode("edit");
      const forkedIdentifier = generatePlanIdentifier();
      setPlanIdentifier(forkedIdentifier);
      setHasUnsavedChanges(true);
    }
  }, [mode]);

  const startEditingInPlace = useCallback((step?: number) => {
    if (mode === "view") {
      setMode("edit");
      setIsMyPlanEdit(true);
      if (step && step >= 1 && step <= 6) {
        setCurrentStep(step);
      }
    }
  }, [mode]);

  // Get display plan ID
  const getDisplayPlanId = useCallback(() => {
    if (mode === "view" && originalPlanId) {
      return originalPlanId;
    }
    if (planIdentifier) {
      return planIdentifier;
    }
    return "New";
  }, [mode, originalPlanId, planIdentifier]);

  return {
    form,
    currentStep,
    completedSteps,
    sessionUid,
    mode,
    planIdentifier,
    groupId,
    hasUnsavedChanges,
    isMyPlanEdit,
    getDisplayPlanId,
    startEditing,
    startEditingInPlace,
    markAsSaved,
    clearDraft,
    setExternalGroupId,
    nextStep,
    prevStep,
    goToStep,
    saveDraft,
    saveCurrentDraft,
    forkAndSave,
    deployPlan,
    checkout,
    isStepCompleted,
    isCreating: createPlanMutation.isPending,
    isDeploying: deployPlanMutation.isPending,
  };
}