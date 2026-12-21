import { useState, useEffect } from "react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { apiRequest } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { CheckCircle2, Circle, Clock, XCircle, Play, RefreshCw, AlertCircle, Globe, ChevronDown, Check } from "lucide-react";
import { STEP_CONFIGS, STEP_NAMES, STEP_DESCRIPTIONS } from "@/lib/matrixx-defaults";
import type { MatrixxServiceConfig } from "@shared/schema";

interface GlobalTemplate {
  id: number;
  name: string;
  description?: string;
  planData: any;
  isGlobal: boolean;
  createdAt: string;
}

interface MatrixxConfigurationDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  templateId: number;
  existingConfig?: MatrixxServiceConfig | null;
  onConfigCreated?: () => void;
}

type StepStatus = "pending" | "in-progress" | "completed" | "failed";

interface StepConfig {
  config: any;
  status: StepStatus;
  response: any;
}

const INITIAL_TEMPLATE_DISPLAY_COUNT = 5;

export function MatrixxConfigurationDialog({
  open,
  onOpenChange,
  templateId,
  existingConfig,
  onConfigCreated,
}: MatrixxConfigurationDialogProps) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  
  const [configId, setConfigId] = useState<string | null>(existingConfig?.id || null);
  const [configName, setConfigName] = useState(existingConfig?.configName || "Default Configuration");
  const [showAllTemplates, setShowAllTemplates] = useState(false);
  const [selectedTemplateId, setSelectedTemplateId] = useState<number | null>(null);
  
  const [step1, setStep1] = useState<StepConfig>({
    config: existingConfig?.step1Config || STEP_CONFIGS[1],
    status: (existingConfig?.step1Status as StepStatus) || "pending",
    response: existingConfig?.step1Response || null,
  });
  
  const [step2, setStep2] = useState<StepConfig>({
    config: existingConfig?.step2Config || STEP_CONFIGS[2],
    status: (existingConfig?.step2Status as StepStatus) || "pending",
    response: existingConfig?.step2Response || null,
  });
  
  const [step3, setStep3] = useState<StepConfig>({
    config: existingConfig?.step3Config || STEP_CONFIGS[3],
    status: (existingConfig?.step3Status as StepStatus) || "pending",
    response: existingConfig?.step3Response || null,
  });

  // Fetch global templates
  const { data: globalTemplates = [], isLoading: templatesLoading } = useQuery<GlobalTemplate[]>({
    queryKey: ["/api/templates/global"],
    queryFn: async () => {
      const response = await apiRequest("GET", "/api/templates/global");
      return response.json();
    },
    enabled: open,
  });

  // Reset state when dialog opens
  useEffect(() => {
    if (open) {
      setSelectedTemplateId(null);
      setShowAllTemplates(false);
    }
  }, [open]);

  // Auto-select North America plan on dialog open
  useEffect(() => {
    if (open && globalTemplates.length > 0 && selectedTemplateId === null) {
      const northAmericaTemplate = globalTemplates.find(
        (t) => t.name.toLowerCase().includes("north america")
      );
      if (northAmericaTemplate) {
        setSelectedTemplateId(northAmericaTemplate.id);
        applyTemplateToConfig(northAmericaTemplate);
      }
    }
  }, [open, globalTemplates, selectedTemplateId]);

  // Apply template configuration to steps
  const applyTemplateToConfig = (template: GlobalTemplate) => {
    // Update config name based on template
    setConfigName(`${template.name} Configuration`);
    
    if (template.planData) {
      // If template has Matrixx-specific step configurations, apply them directly
      if (template.planData.step1Config) {
        setStep1(prev => ({ ...prev, config: template.planData.step1Config }));
      }
      if (template.planData.step2Config) {
        setStep2(prev => ({ ...prev, config: template.planData.step2Config }));
      }
      if (template.planData.step3Config) {
        setStep3(prev => ({ ...prev, config: template.planData.step3Config }));
      }
      
      // If template has plan data (from plan wizard), merge relevant fields into step configs
      // This allows plan templates to pre-populate Matrixx configs with plan-specific data
      if (template.planData.name || template.planData.description || template.planData.country) {
        // Update step1 with plan info for the user/group creation step
        setStep1(prev => ({
          ...prev,
          config: {
            ...prev.config,
            planName: template.planData.name || prev.config.planName,
            planDescription: template.planData.description || prev.config.planDescription,
            country: template.planData.country || prev.config.country,
          }
        }));
      }
    }
  };

  const handleTemplateSelect = (template: GlobalTemplate) => {
    setSelectedTemplateId(template.id);
    applyTemplateToConfig(template);
    toast({
      title: "Template Applied",
      description: `Applied "${template.name}" template configuration`,
    });
  };

  const displayedTemplates = showAllTemplates 
    ? globalTemplates 
    : globalTemplates.slice(0, INITIAL_TEMPLATE_DISPLAY_COUNT);
  
  const hasMoreTemplates = globalTemplates.length > INITIAL_TEMPLATE_DISPLAY_COUNT;

  // Create or update config mutation
  const saveConfigMutation = useMutation({
    mutationFn: async () => {
      const data = {
        templateId,
        configName,
        configData: {},
        step1Config: step1.config,
        step2Config: step2.config,
        step3Config: step3.config,
      };
      
      if (configId) {
        const res = await apiRequest("PATCH", `/api/admin/matrixx-configs/${configId}`, data);
        return await res.json();
      } else {
        const res = await apiRequest("POST", "/api/admin/matrixx-configs", data);
        return await res.json();
      }
    },
    onSuccess: (data) => {
      if (!configId) {
        setConfigId(data.id);
      }
      queryClient.invalidateQueries({ queryKey: ["/api/admin/matrixx-configs"] });
      queryClient.invalidateQueries({ queryKey: ["/api/admin/service-templates"] });
      toast({
        title: "Configuration Saved",
        description: "Matrixx configuration saved successfully",
      });
      if (onConfigCreated) {
        onConfigCreated();
      }
    },
    onError: () => {
      toast({
        title: "Error",
        description: "Failed to save configuration",
        variant: "destructive",
      });
    },
  });

  // Execute step mutation
  const executeStepMutation = useMutation({
    mutationFn: async ({ stepNumber, configId: passedConfigId }: { stepNumber: number; configId: string }) => {
      if (!passedConfigId) {
        throw new Error("Configuration must be saved first");
      }
      
      const res = await apiRequest(
        "POST",
        `/api/admin/matrixx-configs/${passedConfigId}/step/${stepNumber}/execute`,
        { testMode: true }
      );
      return await res.json();
    },
    onSuccess: (data, variables) => {
      const { stepNumber } = variables;
      const { response } = data;
      
      // Update the local state with the new status and response
      if (stepNumber === 1) {
        setStep1(prev => ({ ...prev, status: "completed", response }));
      } else if (stepNumber === 2) {
        setStep2(prev => ({ ...prev, status: "completed", response }));
      } else if (stepNumber === 3) {
        setStep3(prev => ({ ...prev, status: "completed", response }));
      }
      
      queryClient.invalidateQueries({ queryKey: ["/api/admin/matrixx-configs"] });
      toast({
        title: "Step Executed",
        description: `Step ${stepNumber} executed successfully (test mode)`,
      });
    },
    onError: (error: any, variables) => {
      const { stepNumber } = variables;
      
      // Update the local state to show failed status
      if (stepNumber === 1) {
        setStep1(prev => ({ ...prev, status: "failed" }));
      } else if (stepNumber === 2) {
        setStep2(prev => ({ ...prev, status: "failed" }));
      } else if (stepNumber === 3) {
        setStep3(prev => ({ ...prev, status: "failed" }));
      }
      
      toast({
        title: "Execution Failed",
        description: error?.message || `Failed to execute Step ${stepNumber}`,
        variant: "destructive",
      });
    },
  });

  // Reset workflow mutation
  const resetWorkflowMutation = useMutation({
    mutationFn: async () => {
      if (!configId) return;
      const res = await apiRequest("POST", `/api/admin/matrixx-configs/${configId}/reset`);
      return await res.json();
    },
    onSuccess: () => {
      setStep1(prev => ({ ...prev, status: "pending", response: null }));
      setStep2(prev => ({ ...prev, status: "pending", response: null }));
      setStep3(prev => ({ ...prev, status: "pending", response: null }));
      queryClient.invalidateQueries({ queryKey: ["/api/admin/matrixx-configs"] });
      toast({
        title: "Workflow Reset",
        description: "All steps have been reset to pending",
      });
    },
  });

  const handleSaveConfig = async () => {
    const result = await saveConfigMutation.mutateAsync();
    // Update configId if this was a new configuration
    if (result && result.id && !configId) {
      setConfigId(result.id);
    }
    return result;
  };

  const handleExecuteStep = async (stepNumber: number) => {
    // Save config first if not saved and get the new ID
    let currentConfigId = configId;
    if (!currentConfigId) {
      const result = await handleSaveConfig();
      currentConfigId = result.id;
    }
    
    // Now execute with the correct config ID
    if (currentConfigId) {
      await executeStepMutation.mutateAsync({ stepNumber, configId: currentConfigId });
    }
  };

  const getStatusIcon = (status: StepStatus) => {
    switch (status) {
      case "completed":
        return <CheckCircle2 className="h-5 w-5 text-green-500" data-testid="icon-completed" />;
      case "in-progress":
        return <Clock className="h-5 w-5 text-blue-500 animate-pulse" data-testid="icon-in-progress" />;
      case "failed":
        return <XCircle className="h-5 w-5 text-red-500" data-testid="icon-failed" />;
      default:
        return <Circle className="h-5 w-5 text-muted-foreground" data-testid="icon-pending" />;
    }
  };

  const getStatusBadge = (status: StepStatus) => {
    const variants: Record<StepStatus, any> = {
      "pending": "outline",
      "in-progress": "default",
      "completed": "success",
      "failed": "destructive",
    };
    
    return (
      <Badge variant={variants[status]} data-testid={`badge-${status}`}>
        {status}
      </Badge>
    );
  };

  const isStepLocked = (stepNumber: number): boolean => {
    if (stepNumber === 1) return false;
    if (stepNumber === 2) return step1.status !== "completed";
    if (stepNumber === 3) return step2.status !== "completed";
    return false;
  };

  const canExecuteStep = (stepNumber: number): boolean => {
    if (isStepLocked(stepNumber)) return false;
    
    if (stepNumber === 1) return step1.status === "pending" || step1.status === "failed";
    if (stepNumber === 2) return step2.status === "pending" || step2.status === "failed";
    if (stepNumber === 3) return step3.status === "pending" || step3.status === "failed";
    return false;
  };

  const renderStepPanel = (stepNumber: 1 | 2 | 3) => {
    const stepData = stepNumber === 1 ? step1 : stepNumber === 2 ? step2 : step3;
    const setStepData = stepNumber === 1 ? setStep1 : stepNumber === 2 ? setStep2 : setStep3;
    const locked = isStepLocked(stepNumber);

    return (
      <div className="space-y-4" data-testid={`step-panel-${stepNumber}`}>
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            {getStatusIcon(stepData.status)}
            <div>
              <h3 className="font-semibold text-lg" data-testid={`step-title-${stepNumber}`}>
                {STEP_NAMES[stepNumber]}
              </h3>
              <p className="text-sm text-muted-foreground" data-testid={`step-description-${stepNumber}`}>
                {STEP_DESCRIPTIONS[stepNumber]}
              </p>
            </div>
          </div>
          {getStatusBadge(stepData.status)}
        </div>

        {locked && (
          <Card className="p-4 bg-muted" data-testid={`step-locked-${stepNumber}`}>
            <div className="flex items-center gap-2 text-muted-foreground">
              <AlertCircle className="h-4 w-4" />
              <span className="text-sm">
                Complete Step {stepNumber - 1} before executing this step
              </span>
            </div>
          </Card>
        )}

        <Tabs defaultValue="config" className="w-full">
          <TabsList className="grid w-full grid-cols-2">
            <TabsTrigger value="config" data-testid={`tab-config-${stepNumber}`}>Configuration</TabsTrigger>
            <TabsTrigger value="response" data-testid={`tab-response-${stepNumber}`}>Response</TabsTrigger>
          </TabsList>

          <TabsContent value="config" className="space-y-4">
            <Textarea
              value={JSON.stringify(stepData.config, null, 2)}
              onChange={(e) => {
                try {
                  const parsed = JSON.parse(e.target.value);
                  setStepData(prev => ({ ...prev, config: parsed }));
                } catch {
                  // Invalid JSON, don't update
                }
              }}
              className="font-mono text-sm min-h-[400px]"
              placeholder="JSON configuration..."
              data-testid={`config-editor-${stepNumber}`}
            />
            
            <div className="flex gap-2">
              <Button
                onClick={() => handleExecuteStep(stepNumber)}
                disabled={!canExecuteStep(stepNumber) || executeStepMutation.isPending}
                data-testid={`button-execute-${stepNumber}`}
              >
                <Play className="h-4 w-4 mr-2" />
                {executeStepMutation.isPending ? "Executing..." : "Execute Step"}
              </Button>
              
              {stepData.status === "failed" && (
                <Button
                  variant="outline"
                  onClick={() => handleExecuteStep(stepNumber)}
                  data-testid={`button-retry-${stepNumber}`}
                >
                  <RefreshCw className="h-4 w-4 mr-2" />
                  Retry
                </Button>
              )}
            </div>
          </TabsContent>

          <TabsContent value="response">
            <Textarea
              value={stepData.response ? JSON.stringify(stepData.response, null, 2) : "No response yet"}
              readOnly
              className="font-mono text-sm min-h-[400px] bg-muted"
              data-testid={`response-viewer-${stepNumber}`}
            />
          </TabsContent>
        </Tabs>
      </div>
    );
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-4xl max-h-[90vh] overflow-y-auto" data-testid="matrixx-config-dialog">
        <DialogHeader>
          <DialogTitle data-testid="dialog-title">Matrixx 3-Step Configuration Workflow</DialogTitle>
          <DialogDescription data-testid="dialog-description">
            Configure and execute the 3-step Matrixx provisioning flow
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-6">
          {/* Global Plan Templates Section */}
          {globalTemplates.length > 0 && (
            <div className="space-y-3" data-testid="templates-section">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-medium flex items-center gap-2">
                  <Globe className="h-4 w-4" />
                  Global Plan Templates
                </h3>
                <Badge variant="secondary" className="text-xs">
                  {globalTemplates.length} available
                </Badge>
              </div>
              
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                {displayedTemplates.map((template) => (
                  <Card
                    key={template.id}
                    className={`cursor-pointer transition-all hover:shadow-md ${
                      selectedTemplateId === template.id 
                        ? "ring-2 ring-primary border-primary" 
                        : "hover:border-primary/50"
                    }`}
                    onClick={() => handleTemplateSelect(template)}
                    data-testid={`template-card-${template.id}`}
                  >
                    <CardHeader className="p-3 pb-2">
                      <div className="flex items-start justify-between gap-2">
                        <CardTitle className="text-sm font-medium line-clamp-1">
                          {template.name}
                        </CardTitle>
                        {selectedTemplateId === template.id && (
                          <Check className="h-4 w-4 text-primary flex-shrink-0" />
                        )}
                      </div>
                      {template.description && (
                        <CardDescription className="text-xs line-clamp-2">
                          {template.description}
                        </CardDescription>
                      )}
                    </CardHeader>
                  </Card>
                ))}
              </div>
              
              {hasMoreTemplates && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setShowAllTemplates(!showAllTemplates)}
                  className="w-full text-muted-foreground"
                  data-testid="show-more-templates-button"
                >
                  <ChevronDown className={`h-4 w-4 mr-2 transition-transform ${showAllTemplates ? "rotate-180" : ""}`} />
                  {showAllTemplates 
                    ? "Show Less" 
                    : `Show ${globalTemplates.length - INITIAL_TEMPLATE_DISPLAY_COUNT} More Templates`
                  }
                </Button>
              )}
            </div>
          )}

          {templatesLoading && (
            <div className="text-center py-4 text-sm text-muted-foreground">
              Loading templates...
            </div>
          )}

          {/* Workflow Progress Stepper */}
          <div className="flex items-center justify-between p-4 border rounded-lg bg-muted/50" data-testid="workflow-stepper">
            <div className="flex items-center gap-2">
              {getStatusIcon(step1.status)}
              <span className="text-sm font-medium">Step 1</span>
            </div>
            <div className="flex-1 h-0.5 bg-border mx-2" />
            <div className="flex items-center gap-2">
              {getStatusIcon(step2.status)}
              <span className="text-sm font-medium">Step 2</span>
            </div>
            <div className="flex-1 h-0.5 bg-border mx-2" />
            <div className="flex items-center gap-2">
              {getStatusIcon(step3.status)}
              <span className="text-sm font-medium">Step 3</span>
            </div>
          </div>

          {/* Action Buttons */}
          <div className="flex gap-2">
            <Button
              onClick={handleSaveConfig}
              disabled={saveConfigMutation.isPending}
              data-testid="button-save-config"
            >
              {saveConfigMutation.isPending ? "Saving..." : configId ? "Update Configuration" : "Save Configuration"}
            </Button>
            
            {configId && (
              <Button
                variant="outline"
                onClick={() => resetWorkflowMutation.mutate()}
                disabled={resetWorkflowMutation.isPending}
                data-testid="button-reset-workflow"
              >
                <RefreshCw className="h-4 w-4 mr-2" />
                Reset Workflow
              </Button>
            )}
          </div>

          {/* Step Panels */}
          <Tabs defaultValue="step1" className="w-full">
            <TabsList className="grid w-full grid-cols-3">
              <TabsTrigger value="step1" data-testid="tab-step-1">
                Step 1: User/Group
              </TabsTrigger>
              <TabsTrigger value="step2" data-testid="tab-step-2">
                Step 2: Line/Subscription
              </TabsTrigger>
              <TabsTrigger value="step3" data-testid="tab-step-3">
                Step 3: Plan Purchase
              </TabsTrigger>
            </TabsList>

            <TabsContent value="step1">
              {renderStepPanel(1)}
            </TabsContent>

            <TabsContent value="step2">
              {renderStepPanel(2)}
            </TabsContent>

            <TabsContent value="step3">
              {renderStepPanel(3)}
            </TabsContent>
          </Tabs>
        </div>
      </DialogContent>
    </Dialog>
  );
}
