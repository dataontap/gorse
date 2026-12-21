import { useQuery, useMutation } from "@tanstack/react-query";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { Loader2, Plus, Cpu, Shield, Key, CheckCircle2, XCircle, AlertCircle, Sparkles, RefreshCw, Bot, Settings2, Power, Wifi, WifiOff, Globe, Lock } from "lucide-react";
import { useState } from "react";
import { SelectAiConfiguration } from "@shared/schema";

interface TaasAgentStatus {
  apiKeyConfigured: boolean;
  assistantIdConfigured: boolean;
  assistantId: string | null;
  verified: boolean;
  verifyError: string | null;
  secretName_apiKey: string;
  secretName_assistantId: string;
}

function AgentCard({ agent, onEdit, onToggle, isToggling }: {
  agent: SelectAiConfiguration;
  onEdit: () => void;
  onToggle: () => void;
  isToggling: boolean;
}) {
  const statusColor = agent.mcpConnectionStatus === "connected" ? "text-green-500" : agent.mcpConnectionStatus === "error" ? "text-red-500" : "text-muted-foreground";
  const StatusIcon = agent.mcpConnectionStatus === "connected" ? Wifi : WifiOff;

  return (
    <Card className={`transition-all ${agent.isActive ? "border-blue-200 dark:border-blue-800" : "opacity-70"}`}>
      <CardHeader className="pb-3">
        <div className="flex items-start justify-between">
          <div className="flex items-center gap-2 min-w-0">
            <Bot className={`h-5 w-5 shrink-0 ${agent.isActive ? "text-blue-600" : "text-muted-foreground"}`} />
            <CardTitle className="text-sm font-semibold truncate">{agent.name}</CardTitle>
          </div>
          <Badge variant={agent.isActive ? "default" : "secondary"} className="text-[10px] shrink-0 ml-2">
            {agent.isActive ? "Active" : "Inactive"}
          </Badge>
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="space-y-2 text-xs">
          <div className="flex items-center gap-2">
            <Globe className="h-3 w-3 text-muted-foreground shrink-0" />
            <span className="text-muted-foreground truncate">{agent.mcpEndpoint || "No endpoint configured"}</span>
          </div>
          <div className="flex items-center gap-2">
            <Lock className="h-3 w-3 text-muted-foreground shrink-0" />
            <span className="text-muted-foreground capitalize">{agent.mcpAuthType || "none"}</span>
          </div>
          <div className="flex items-center gap-2">
            <StatusIcon className={`h-3 w-3 shrink-0 ${statusColor}`} />
            <span className={`capitalize ${statusColor}`}>{agent.mcpConnectionStatus || "disconnected"}</span>
            <span className="text-muted-foreground">·</span>
            <span className="text-muted-foreground">{agent.mcpStreamFormat || "json"}</span>
          </div>
        </div>
        <div className="flex items-center gap-2 pt-1">
          <Button variant="outline" size="sm" className="flex-1 gap-1.5 text-xs" onClick={onEdit}>
            <Settings2 className="h-3 w-3" />
            Edit
          </Button>
          <Button
            variant={agent.isActive ? "destructive" : "default"}
            size="sm"
            className="gap-1.5 text-xs"
            onClick={onToggle}
            disabled={isToggling}
          >
            {isToggling ? <Loader2 className="h-3 w-3 animate-spin" /> : <Power className="h-3 w-3" />}
            {agent.isActive ? "Disable" : "Enable"}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

function AgentEditModal({ agent, onClose }: { agent: SelectAiConfiguration; onClose: () => void }) {
  const { toast } = useToast();
  const [endpoint, setEndpoint] = useState(agent.mcpEndpoint || "");
  const [authType, setAuthType] = useState(agent.mcpAuthType || "none");
  const [streamFormat, setStreamFormat] = useState(agent.mcpStreamFormat || "json");
  const [pollingInterval, setPollingInterval] = useState(String(agent.mcpPollingInterval ?? 30));
  const [apiKeyValue, setApiKeyValue] = useState("");
  const [bearerToken, setBearerToken] = useState("");

  const updateMutation = useMutation({
    mutationFn: async (data: any) => {
      const res = await apiRequest("PATCH", `/api/admin/ai-agents/${agent.id}`, data);
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/ai-agents"] });
      toast({ title: "Agent configuration updated" });
      onClose();
    },
    onError: () => {
      toast({ title: "Failed to update agent", variant: "destructive" });
    },
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const authConfig: any = {};
    if (authType === "api_key" && apiKeyValue) {
      authConfig.apiKey = apiKeyValue;
    } else if (authType === "bearer" && bearerToken) {
      authConfig.token = bearerToken;
    }

    updateMutation.mutate({
      mcpEndpoint: endpoint,
      mcpAuthType: authType,
      mcpAuthConfig: Object.keys(authConfig).length > 0 ? authConfig : agent.mcpAuthConfig,
      mcpStreamFormat: streamFormat,
      mcpPollingInterval: parseInt(pollingInterval) || 30,
    });
  };

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
      <Card className="w-full max-w-lg max-h-[90vh] overflow-y-auto">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Bot className="h-5 w-5 text-blue-600" />
            {agent.name}
          </CardTitle>
          <CardDescription>Configure MCP stream settings for this agent</CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="mcpEndpoint">MCP Endpoint URL</Label>
              <Input
                id="mcpEndpoint"
                value={endpoint}
                onChange={(e) => setEndpoint(e.target.value)}
                placeholder="https://mcp.example.com/stream"
              />
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label>Authentication Type</Label>
                <Select value={authType} onValueChange={setAuthType}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">None</SelectItem>
                    <SelectItem value="api_key">API Key</SelectItem>
                    <SelectItem value="bearer">Bearer Token</SelectItem>
                    <SelectItem value="oauth2">OAuth 2.0</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label>Stream Format</Label>
                <Select value={streamFormat} onValueChange={setStreamFormat}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="json">JSON</SelectItem>
                    <SelectItem value="sse">SSE</SelectItem>
                    <SelectItem value="ndjson">NDJSON</SelectItem>
                    <SelectItem value="protobuf">Protobuf</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>

            {authType === "api_key" && (
              <div className="space-y-2">
                <Label htmlFor="apiKey">API Key</Label>
                <Input
                  id="apiKey"
                  type="password"
                  value={apiKeyValue}
                  onChange={(e) => setApiKeyValue(e.target.value)}
                  placeholder="Leave empty to keep existing key"
                />
              </div>
            )}

            {authType === "bearer" && (
              <div className="space-y-2">
                <Label htmlFor="bearerToken">Bearer Token</Label>
                <Input
                  id="bearerToken"
                  type="password"
                  value={bearerToken}
                  onChange={(e) => setBearerToken(e.target.value)}
                  placeholder="Leave empty to keep existing token"
                />
              </div>
            )}

            {authType === "oauth2" && (
              <div className="p-3 rounded-lg border border-amber-200 bg-amber-50 dark:bg-amber-950/20 dark:border-amber-800">
                <p className="text-xs text-amber-700 dark:text-amber-300">
                  OAuth 2.0 configuration is managed externally. Set the endpoint and stream format here.
                </p>
              </div>
            )}

            <div className="space-y-2">
              <Label htmlFor="pollingInterval">Polling Interval (seconds)</Label>
              <Input
                id="pollingInterval"
                type="number"
                min="5"
                max="3600"
                value={pollingInterval}
                onChange={(e) => setPollingInterval(e.target.value)}
              />
              <p className="text-[10px] text-muted-foreground">How often to poll the MCP endpoint (5–3600 seconds)</p>
            </div>

            <div className="flex justify-end gap-3 pt-4">
              <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
              <Button type="submit" disabled={updateMutation.isPending}>
                {updateMutation.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                Save Configuration
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}

export default function AdminAiConfig() {
  const { toast } = useToast();
  const [isAdding, setIsAdding] = useState(false);
  const [editingAgent, setEditingAgent] = useState<SelectAiConfiguration | null>(null);
  const [togglingId, setTogglingId] = useState<string | null>(null);

  const { data: configs, isLoading } = useQuery<SelectAiConfiguration[]>({
    queryKey: ["/api/admin/ai-configs"],
  });

  const { data: agents, isLoading: isLoadingAgents } = useQuery<SelectAiConfiguration[]>({
    queryKey: ["/api/admin/ai-agents"],
  });

  const { data: taasStatus, isLoading: isLoadingTaas, refetch: refetchTaas, isFetching: isFetchingTaas } = useQuery<TaasAgentStatus>({
    queryKey: ["/api/admin/taas-agent-status"],
  });

  const createMutation = useMutation({
    mutationFn: async (data: any) => {
      const res = await apiRequest("POST", "/api/admin/ai-configs", data);
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/ai-configs"] });
      setIsAdding(false);
      toast({ title: "AI Configuration created" });
    },
  });

  const toggleMutation = useMutation({
    mutationFn: async ({ id, isActive }: { id: string; isActive: boolean }) => {
      setTogglingId(id);
      const res = await apiRequest("PATCH", `/api/admin/ai-agents/${id}/toggle`, { isActive });
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/ai-agents"] });
      toast({ title: "Agent status updated" });
    },
    onError: () => {
      toast({ title: "Failed to update agent status", variant: "destructive" });
    },
    onSettled: () => {
      setTogglingId(null);
    },
  });

  if (isLoading || isLoadingAgents) {
    return (
      <div className="flex items-center justify-center min-h-[400px]">
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
      </div>
    );
  }

  const allConfigured = taasStatus?.apiKeyConfigured && taasStatus?.assistantIdConfigured;

  return (
    <div className="container mx-auto px-4 py-8 space-y-8">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-3xl font-bold flex items-center gap-2">
            <Cpu className="h-8 w-8 text-primary" />
            AI Configuration
          </h1>
          <p className="text-muted-foreground mt-1">Manage AI models and integrations</p>
        </div>
        <Button onClick={() => setIsAdding(true)} className="gap-2">
          <Plus className="h-4 w-4" />
          Add Configuration
        </Button>
      </div>

      {/* AI Agents Section */}
      <div>
        <div className="flex items-center gap-2 mb-4">
          <Bot className="h-5 w-5 text-blue-600" />
          <h2 className="text-lg font-semibold">AI Agents</h2>
          <Badge variant="outline" className="text-[10px]">{agents?.length || 0} agents</Badge>
        </div>
        <p className="text-sm text-muted-foreground mb-4">
          Telecom AI agents with MCP stream connectivity. Configure endpoints, authentication, and stream settings for each agent.
        </p>
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
          {agents?.map((agent) => (
            <AgentCard
              key={agent.id}
              agent={agent}
              onEdit={() => setEditingAgent(agent)}
              onToggle={() => toggleMutation.mutate({ id: agent.id, isActive: !agent.isActive })}
              isToggling={togglingId === agent.id}
            />
          ))}
        </div>
      </div>

      {/* TaaS Help Agent Status Card */}
      <Card className="border-purple-200 dark:border-purple-800">
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2">
            <Sparkles className="h-5 w-5 text-purple-600" />
            TaaS Help & Support Agent
          </CardTitle>
          <CardDescription>
            Dedicated OpenAI Assistant powering the TaaS Help Pill, Help Center search, and Support page AI.
            The assistant's custom instructions, knowledge files, and model are all managed in your OpenAI dashboard.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {isLoadingTaas ? (
            <div className="flex items-center gap-2 text-muted-foreground text-sm">
              <Loader2 className="h-4 w-4 animate-spin" />
              Checking configuration...
            </div>
          ) : (
            <>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="flex items-start gap-3 p-3 rounded-lg border bg-muted/30">
                  <div className="mt-0.5">
                    {taasStatus?.apiKeyConfigured
                      ? <CheckCircle2 className="h-4 w-4 text-green-500" />
                      : <XCircle className="h-4 w-4 text-red-500" />}
                  </div>
                  <div className="min-w-0">
                    <p className="text-sm font-medium">API Key</p>
                    <p className="text-xs text-muted-foreground font-mono">
                      Secret: <span className="text-foreground">{taasStatus?.secretName_apiKey}</span>
                    </p>
                    <Badge variant={taasStatus?.apiKeyConfigured ? "default" : "destructive"} className="mt-1 text-[10px]">
                      {taasStatus?.apiKeyConfigured ? "Configured" : "Not set"}
                    </Badge>
                  </div>
                </div>

                <div className="flex items-start gap-3 p-3 rounded-lg border bg-muted/30">
                  <div className="mt-0.5">
                    {taasStatus?.assistantIdConfigured
                      ? <CheckCircle2 className="h-4 w-4 text-green-500" />
                      : <XCircle className="h-4 w-4 text-red-500" />}
                  </div>
                  <div className="min-w-0">
                    <p className="text-sm font-medium">Assistant ID</p>
                    <p className="text-xs text-muted-foreground font-mono">
                      Secret: <span className="text-foreground">{taasStatus?.secretName_assistantId}</span>
                    </p>
                    {taasStatus?.assistantId && (
                      <p className="text-xs font-mono text-purple-600 dark:text-purple-400 mt-0.5">{taasStatus.assistantId}</p>
                    )}
                    <Badge variant={taasStatus?.assistantIdConfigured ? "default" : "destructive"} className="mt-1 text-[10px]">
                      {taasStatus?.assistantIdConfigured ? "Configured" : "Not set"}
                    </Badge>
                  </div>
                </div>
              </div>

              {allConfigured && (
                <div className={`flex items-start gap-3 p-3 rounded-lg border ${taasStatus?.verified ? "border-green-200 bg-green-50 dark:bg-green-950/20 dark:border-green-800" : "border-red-200 bg-red-50 dark:bg-red-950/20 dark:border-red-800"}`}>
                  {taasStatus?.verified
                    ? <CheckCircle2 className="h-4 w-4 text-green-600 mt-0.5 shrink-0" />
                    : <AlertCircle className="h-4 w-4 text-red-600 mt-0.5 shrink-0" />}
                  <div>
                    <p className="text-sm font-medium">
                      {taasStatus?.verified ? "Assistant verified and reachable" : "Verification failed"}
                    </p>
                    {taasStatus?.verifyError && (
                      <p className="text-xs text-red-600 dark:text-red-400 mt-0.5">{taasStatus.verifyError}</p>
                    )}
                  </div>
                </div>
              )}

              {!allConfigured && (
                <div className="flex items-start gap-3 p-3 rounded-lg border border-amber-200 bg-amber-50 dark:bg-amber-950/20 dark:border-amber-800">
                  <AlertCircle className="h-4 w-4 text-amber-600 mt-0.5 shrink-0" />
                  <div className="text-sm">
                    <p className="font-medium text-amber-800 dark:text-amber-200">Secrets not fully configured</p>
                    <p className="text-xs text-amber-700 dark:text-amber-300 mt-0.5">
                      Add <code className="font-mono">TAAS_GPT_API_KEY</code> and <code className="font-mono">TAAS_ASSISTANT_ID</code> to Replit Secrets to enable the TaaS assistant. Until then, the help system will fall back to the platform's default AI.
                    </p>
                  </div>
                </div>
              )}

              <div className="flex items-center justify-between pt-1">
                <p className="text-xs text-muted-foreground">
                  Manage your assistant at <span className="font-mono">platform.openai.com/assistants</span>
                </p>
                <Button variant="outline" size="sm" onClick={() => refetchTaas()} disabled={isFetchingTaas} className="gap-1.5 text-xs">
                  {isFetchingTaas ? <Loader2 className="h-3 w-3 animate-spin" /> : <RefreshCw className="h-3 w-3" />}
                  Test Connection
                </Button>
              </div>
            </>
          )}
        </CardContent>
      </Card>

      {/* Other AI Configurations */}
      {configs && configs.length > 0 && (
        <div>
          <h2 className="text-lg font-semibold mb-4">Other AI Configurations</h2>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {configs.map((config) => (
              <Card key={config.id}>
                <CardHeader>
                  <CardTitle className="flex items-center justify-between">
                    <span>{config.name}</span>
                    <Shield className={`h-4 w-4 ${config.isActive ? "text-green-500" : "text-muted-foreground"}`} />
                  </CardTitle>
                  <CardDescription>{config.provider} - {config.modelId}</CardDescription>
                </CardHeader>
                <CardContent className="space-y-2">
                  <div className="flex items-center gap-2 text-sm text-muted-foreground">
                    <Key className="h-3 w-3" />
                    <span className="truncate">{config.awsSecretArn || "No AWS Secret attached"}</span>
                  </div>
                  <div className="text-xs font-mono bg-muted p-2 rounded">
                    Region: {config.awsRegion}
                  </div>
                </CardContent>
              </Card>
            ))}
          </div>
        </div>
      )}

      {isAdding && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
          <Card className="w-full max-w-lg">
            <CardHeader>
              <CardTitle>New AI Configuration</CardTitle>
              <CardDescription>Configure AI model parameters and AWS Secrets link</CardDescription>
            </CardHeader>
            <CardContent>
              <form onSubmit={(e) => {
                e.preventDefault();
                const formData = new FormData(e.currentTarget);
                createMutation.mutate({
                  name: formData.get("name"),
                  provider: formData.get("provider"),
                  modelId: formData.get("modelId"),
                  awsSecretArn: formData.get("awsSecretArn"),
                  awsRegion: formData.get("awsRegion"),
                  isActive: true,
                });
              }} className="space-y-4">
                <div className="space-y-2">
                  <Label htmlFor="name">Friendly Name</Label>
                  <Input id="name" name="name" placeholder="e.g. Content Writer GPT-4" required />
                </div>
                <div className="grid grid-cols-2 gap-4">
                  <div className="space-y-2">
                    <Label htmlFor="provider">Provider</Label>
                    <Select name="provider" defaultValue="openai">
                      <SelectTrigger>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="openai">OpenAI</SelectItem>
                        <SelectItem value="gemini">Google Gemini</SelectItem>
                        <SelectItem value="aws-bedrock">AWS Bedrock</SelectItem>
                        <SelectItem value="anthropic">Anthropic</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="modelId">Model ID</Label>
                    <Input id="modelId" name="modelId" placeholder="e.g. gpt-4-turbo" required />
                  </div>
                </div>
                <div className="space-y-2">
                  <Label htmlFor="awsSecretArn">AWS Secret ARN (Optional)</Label>
                  <Input id="awsSecretArn" name="awsSecretArn" placeholder="arn:aws:secretsmanager:..." />
                  <p className="text-[10px] text-muted-foreground">Link this configuration to an existing AWS Secret for runtime credential fetching</p>
                </div>
                <div className="space-y-2">
                  <Label htmlFor="awsRegion">AWS Region</Label>
                  <Input id="awsRegion" name="awsRegion" defaultValue="us-east-1" />
                </div>
                <div className="flex justify-end gap-3 pt-4">
                  <Button type="button" variant="outline" onClick={() => setIsAdding(false)}>Cancel</Button>
                  <Button type="submit" disabled={createMutation.isPending}>
                    {createMutation.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                    Create Configuration
                  </Button>
                </div>
              </form>
            </CardContent>
          </Card>
        </div>
      )}

      {editingAgent && (
        <AgentEditModal agent={editingAgent} onClose={() => setEditingAgent(null)} />
      )}
    </div>
  );
}
