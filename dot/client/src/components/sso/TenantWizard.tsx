import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { apiRequest } from "@/lib/queryClient";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/hooks/use-toast";
import { 
  ArrowLeft, 
  ArrowRight, 
  Check, 
  Building2, 
  Key,
  FileCode,
  Settings,
  Users
} from "lucide-react";
interface IdpTemplate {
  id: string;
  providerName: string;
  displayName: string;
  protocols: string[];
  scimSupported: boolean;
  setupInstructions?: string;
}

interface TenantWizardProps {
  templates: IdpTemplate[];
  onComplete: () => void;
}

const providerIcons: Record<string, React.ReactNode> = {
  azure_ad: <Building2 className="h-6 w-6 text-blue-500" />,
  google_workspace: <Building2 className="h-6 w-6 text-red-500" />,
  okta: <Key className="h-6 w-6 text-blue-600" />,
  auth0: <Key className="h-6 w-6 text-orange-500" />,
  aws_iam_identity_center: <Building2 className="h-6 w-6 text-yellow-600" />,
  onelogin: <Key className="h-6 w-6 text-purple-500" />,
  ping_identity: <Key className="h-6 w-6 text-green-600" />,
  jumpcloud: <Key className="h-6 w-6 text-teal-500" />,
  salesforce_identity: <Building2 className="h-6 w-6 text-blue-400" />,
  shibboleth: <Key className="h-6 w-6 text-rose-600" />,
  custom: <Settings className="h-6 w-6 text-muted-foreground" />,
};

const steps = [
  { id: "provider", label: "Identity Provider", icon: Key },
  { id: "organization", label: "Organization", icon: Building2 },
  { id: "protocol", label: "Protocol", icon: Settings },
  { id: "metadata", label: "Metadata", icon: FileCode },
  { id: "scim", label: "SCIM Setup", icon: Users },
];

export function TenantWizard({ templates, onComplete }: TenantWizardProps) {
  const { toast } = useToast();
  const [currentStep, setCurrentStep] = useState(0);
  const [formData, setFormData] = useState({
    idpTemplateId: "",
    tenantName: "",
    domainName: "",
    protocol: "SAML2",
    idpMetadataXml: "",
    oidcIssuerUrl: "",
    oidcClientId: "",
    oidcClientSecret: "",
    scimEnabled: false,
    sessionTimeoutHrs: 8,
    idleTimeoutMins: 30,
    defaultRole: "user",
  });

  const selectedTemplate = templates.find(t => t.id === formData.idpTemplateId);

  const createTenantMutation = useMutation({
    mutationFn: async (data: typeof formData) => {
      const response = await apiRequest("POST", "/api/admin/sso/tenants", data);
      return response.json();
    },
    onSuccess: async (tenant) => {
      if (formData.idpMetadataXml && formData.protocol === "SAML2") {
        await apiRequest("POST", `/api/admin/sso/tenants/${tenant.id}/import-metadata`, {
          metadataXml: formData.idpMetadataXml,
        });
      }
      toast({
        title: "SSO Tenant Created",
        description: `Successfully configured SSO for ${formData.tenantName}`,
      });
      onComplete();
    },
    onError: (error: any) => {
      toast({
        title: "Error",
        description: error.message || "Failed to create SSO tenant",
        variant: "destructive",
      });
    },
  });

  const handleNext = () => {
    if (currentStep < steps.length - 1) {
      setCurrentStep(currentStep + 1);
    } else {
      createTenantMutation.mutate(formData);
    }
  };

  const handleBack = () => {
    if (currentStep > 0) {
      setCurrentStep(currentStep - 1);
    }
  };

  const canProceed = () => {
    switch (currentStep) {
      case 0:
        return !!formData.idpTemplateId;
      case 1:
        return formData.tenantName.length > 0 && formData.domainName.length > 0;
      case 2:
        return !!formData.protocol;
      case 3:
        if (formData.protocol === "SAML2") {
          return true; // Metadata is optional for manual config
        }
        return formData.oidcIssuerUrl.length > 0 && formData.oidcClientId.length > 0;
      case 4:
        return true;
      default:
        return true;
    }
  };

  const handleStepClick = (stepIndex: number) => {
    if (stepIndex <= currentStep || canNavigateToStep(stepIndex)) {
      setCurrentStep(stepIndex);
    }
  };

  const canNavigateToStep = (stepIndex: number): boolean => {
    for (let i = 0; i < stepIndex; i++) {
      if (!isStepComplete(i)) return false;
    }
    return true;
  };

  const isStepComplete = (stepIndex: number): boolean => {
    switch (stepIndex) {
      case 0:
        return !!formData.idpTemplateId;
      case 1:
        return formData.tenantName.length > 0 && formData.domainName.length > 0;
      case 2:
        return !!formData.protocol;
      case 3:
        if (formData.protocol === "SAML2") return true;
        return formData.oidcIssuerUrl.length > 0 && formData.oidcClientId.length > 0;
      default:
        return true;
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between border-b pb-4">
        {steps.map((step, index) => {
          const isClickable = index <= currentStep || canNavigateToStep(index);
          return (
            <div
              key={step.id}
              className={`flex items-center ${index > 0 ? "flex-1" : ""}`}
            >
              {index > 0 && (
                <div
                  className={`flex-1 h-0.5 ${
                    index <= currentStep ? "bg-indigo-500" : "border"
                  }`}
                />
              )}
              <button
                type="button"
                onClick={() => handleStepClick(index)}
                disabled={!isClickable}
                className={`flex flex-col items-center gap-1 ${
                  isClickable ? "cursor-pointer" : "cursor-not-allowed opacity-50"
                }`}
              >
                <div
                  className={`flex items-center justify-center w-10 h-10 rounded-full border-2 transition-colors ${
                    index < currentStep
                      ? "bg-indigo-500 border-indigo-500 text-white"
                      : index === currentStep
                      ? "border-indigo-500 text-indigo-500"
                      : "border-border text-muted-foreground"
                  }`}
                >
                  {index < currentStep ? (
                    <Check className="h-5 w-5" />
                  ) : (
                    <step.icon className="h-5 w-5" />
                  )}
                </div>
                <span 
                  className={`text-xs font-medium ${
                    index === currentStep 
                      ? "text-indigo-600 underline underline-offset-2" 
                      : isClickable
                      ? "text-muted-foreground hover:underline underline-offset-2"
                      : "text-muted-foreground"
                  }`}
                >
                  {step.label}
                </span>
              </button>
            </div>
          );
        })}
      </div>

      <div className="min-h-[400px]">
        {currentStep === 0 && (
          <div className="space-y-4">
            <div>
              <h3 className="text-lg font-medium mb-2">Select Identity Provider</h3>
              <p className="text-sm text-muted-foreground mb-4">
                Choose your organization's identity provider to get pre-configured settings.
              </p>
            </div>
            {templates.length === 0 ? (
              <div className="text-center py-8">
                <Key className="h-12 w-12 mx-auto text-muted-foreground mb-3" />
                <p className="text-muted-foreground">Loading identity providers...</p>
              </div>
            ) : (
              <RadioGroup
                value={formData.idpTemplateId}
                onValueChange={(value) => setFormData({ ...formData, idpTemplateId: value })}
                className="grid grid-cols-2 gap-4"
              >
                {templates.map((template) => (
                  <div key={template.id}>
                    <RadioGroupItem
                      value={template.id}
                      id={template.id}
                      className="peer sr-only"
                    />
                    <Label
                      htmlFor={template.id}
                      className="flex flex-col items-center justify-between rounded-md border-2 border-muted bg-popover p-4 hover:bg-accent hover:text-accent-foreground peer-data-[state=checked]:border-indigo-500 [&:has([data-state=checked])]:border-indigo-500 cursor-pointer"
                    >
                      <div className="mb-3">
                        {providerIcons[template.providerName] || (
                          <Key className="h-6 w-6 text-muted-foreground" />
                        )}
                      </div>
                      <span className="font-medium text-center">{template.displayName}</span>
                      <div className="flex gap-1 mt-2">
                        {template.protocols.map((p) => (
                          <span key={p} className="text-xs bg-muted dark:bg-muted px-2 py-0.5 rounded">
                            {p}
                          </span>
                        ))}
                      </div>
                      {template.scimSupported && (
                        <span className="text-xs text-green-600 mt-1">SCIM Supported</span>
                      )}
                    </Label>
                  </div>
                ))}
              </RadioGroup>
            )}
          </div>
        )}

        {currentStep === 1 && (
          <div className="space-y-6">
            <div>
              <h3 className="text-lg font-medium mb-2">Organization Details</h3>
              <p className="text-sm text-muted-foreground mb-4">
                Enter the details of the organization you're configuring SSO for.
              </p>
            </div>
            <div className="space-y-4">
              <div>
                <Label htmlFor="tenantName">Tenant Name</Label>
                <Input
                  id="tenantName"
                  value={formData.tenantName}
                  onChange={(e) => setFormData({ ...formData, tenantName: e.target.value })}
                  placeholder="Acme Corporation"
                />
              </div>
              <div>
                <Label htmlFor="domainName">Corporate Domain</Label>
                <Input
                  id="domainName"
                  value={formData.domainName}
                  onChange={(e) => setFormData({ ...formData, domainName: e.target.value })}
                  placeholder="acme.com"
                />
                <p className="text-xs text-muted-foreground mt-1">
                  Users with email addresses from this domain will be redirected to SSO login.
                </p>
              </div>
            </div>
          </div>
        )}

        {currentStep === 2 && (
          <div className="space-y-6">
            <div>
              <h3 className="text-lg font-medium mb-2">Authentication Protocol</h3>
              <p className="text-sm text-muted-foreground mb-4">
                Select the protocol supported by your identity provider.
              </p>
            </div>
            <RadioGroup
              value={formData.protocol}
              onValueChange={(value) => setFormData({ ...formData, protocol: value })}
              className="space-y-3"
            >
              <div className="flex items-center space-x-3 border rounded-lg p-4">
                <RadioGroupItem value="SAML2" id="saml2" />
                <div className="flex-1">
                  <Label htmlFor="saml2" className="font-medium cursor-pointer">
                    SAML 2.0
                  </Label>
                  <p className="text-sm text-muted-foreground">
                    Enterprise standard for SSO. Recommended for most identity providers.
                  </p>
                </div>
              </div>
              <div className="flex items-center space-x-3 border rounded-lg p-4">
                <RadioGroupItem value="OIDC" id="oidc" />
                <div className="flex-1">
                  <Label htmlFor="oidc" className="font-medium cursor-pointer">
                    OpenID Connect (OIDC)
                  </Label>
                  <p className="text-sm text-muted-foreground">
                    Modern OAuth 2.0 based protocol. Great for cloud-native applications.
                  </p>
                </div>
              </div>
            </RadioGroup>
            <div className="space-y-4 mt-6">
              <div>
                <Label htmlFor="sessionTimeout">Session Timeout (hours)</Label>
                <Input
                  id="sessionTimeout"
                  type="number"
                  min={1}
                  max={24}
                  value={formData.sessionTimeoutHrs}
                  onChange={(e) => setFormData({ ...formData, sessionTimeoutHrs: parseInt(e.target.value) || 8 })}
                />
              </div>
              <div>
                <Label htmlFor="idleTimeout">Idle Timeout (minutes)</Label>
                <Input
                  id="idleTimeout"
                  type="number"
                  min={5}
                  max={120}
                  value={formData.idleTimeoutMins}
                  onChange={(e) => setFormData({ ...formData, idleTimeoutMins: parseInt(e.target.value) || 30 })}
                />
              </div>
            </div>
          </div>
        )}

        {currentStep === 3 && (
          <div className="space-y-6">
            <div>
              <h3 className="text-lg font-medium mb-2">
                {formData.protocol === "SAML2" ? "SAML Configuration" : "OIDC Configuration"}
              </h3>
              <p className="text-sm text-muted-foreground mb-4">
                {formData.protocol === "SAML2"
                  ? "Paste the IdP metadata XML or configure manually."
                  : "Enter your OIDC client credentials."}
              </p>
            </div>
            {formData.protocol === "SAML2" ? (
              <div className="space-y-4">
                <div>
                  <Label htmlFor="metadata">IdP Metadata XML</Label>
                  <Textarea
                    id="metadata"
                    value={formData.idpMetadataXml}
                    onChange={(e) => setFormData({ ...formData, idpMetadataXml: e.target.value })}
                    placeholder="Paste your IdP metadata XML here..."
                    className="min-h-[200px] font-mono text-sm"
                  />
                  <p className="text-xs text-muted-foreground mt-1">
                    You can download this from your IdP's admin console. The metadata will be parsed automatically.
                  </p>
                </div>
                {selectedTemplate?.setupInstructions && (
                  <div className="bg-blue-50 dark:bg-blue-950 p-4 rounded-lg">
                    <h4 className="font-medium text-blue-800 dark:text-blue-200 mb-2">
                      Setup Instructions for {selectedTemplate.displayName}
                    </h4>
                    <div className="text-sm text-blue-700 dark:text-blue-300 whitespace-pre-wrap">
                      {selectedTemplate.setupInstructions.split('\n').slice(0, 10).join('\n')}...
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <div className="space-y-4">
                <div>
                  <Label htmlFor="issuerUrl">Issuer URL</Label>
                  <Input
                    id="issuerUrl"
                    value={formData.oidcIssuerUrl}
                    onChange={(e) => setFormData({ ...formData, oidcIssuerUrl: e.target.value })}
                    placeholder="https://login.microsoftonline.com/{tenant}/v2.0"
                  />
                </div>
                <div>
                  <Label htmlFor="clientId">Client ID</Label>
                  <Input
                    id="clientId"
                    value={formData.oidcClientId}
                    onChange={(e) => setFormData({ ...formData, oidcClientId: e.target.value })}
                    placeholder="your-client-id"
                  />
                </div>
                <div>
                  <Label htmlFor="clientSecret">Client Secret</Label>
                  <Input
                    id="clientSecret"
                    type="password"
                    value={formData.oidcClientSecret}
                    onChange={(e) => setFormData({ ...formData, oidcClientSecret: e.target.value })}
                    placeholder="your-client-secret"
                  />
                </div>
              </div>
            )}
          </div>
        )}

        {currentStep === 4 && (
          <div className="space-y-6">
            <div>
              <h3 className="text-lg font-medium mb-2">SCIM Provisioning</h3>
              <p className="text-sm text-muted-foreground mb-4">
                Enable SCIM 2.0 for automatic user provisioning and lifecycle management.
              </p>
            </div>
            <div className="flex items-center justify-between border rounded-lg p-4">
              <div>
                <Label htmlFor="scimEnabled" className="font-medium cursor-pointer">
                  Enable SCIM Provisioning
                </Label>
                <p className="text-sm text-muted-foreground">
                  Automatically sync users from your IdP to this application.
                </p>
              </div>
              <Switch
                id="scimEnabled"
                checked={formData.scimEnabled}
                onCheckedChange={(checked) => setFormData({ ...formData, scimEnabled: checked })}
              />
            </div>
            <div>
              <Label htmlFor="defaultRole">Default Role for New Users</Label>
              <Select
                value={formData.defaultRole}
                onValueChange={(value) => setFormData({ ...formData, defaultRole: value })}
              >
                <SelectTrigger>
                  <SelectValue placeholder="Select default role" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="user">User</SelectItem>
                  <SelectItem value="tester">Tester</SelectItem>
                  <SelectItem value="admin">Admin</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="bg-green-50 dark:bg-green-950 p-4 rounded-lg">
              <h4 className="font-medium text-green-800 dark:text-green-200 mb-2">
                Ready to Create
              </h4>
              <ul className="text-sm text-green-700 dark:text-green-300 space-y-1">
                <li>Tenant: {formData.tenantName}</li>
                <li>Domain: {formData.domainName}</li>
                <li>Protocol: {formData.protocol}</li>
                <li>SCIM: {formData.scimEnabled ? "Enabled" : "Disabled"}</li>
              </ul>
            </div>
          </div>
        )}
      </div>

      <div className="flex justify-between pt-4 border-t">
        <Button
          variant="outline"
          onClick={handleBack}
          disabled={currentStep === 0}
        >
          <ArrowLeft className="h-4 w-4 mr-2" />
          Back
        </Button>
        <Button
          onClick={handleNext}
          disabled={!canProceed() || createTenantMutation.isPending}
        >
          {currentStep === steps.length - 1 ? (
            <>
              {createTenantMutation.isPending ? "Creating..." : "Create Tenant"}
              <Check className="h-4 w-4 ml-2" />
            </>
          ) : (
            <>
              Next
              <ArrowRight className="h-4 w-4 ml-2" />
            </>
          )}
        </Button>
      </div>
    </div>
  );
}
