import { useEffect, useMemo, useState } from "react";
import { Link } from "wouter";
import { useMutation, useQuery } from "@tanstack/react-query";
import {
  AlertTriangle, CheckCircle2, CircleHelp, ClipboardCheck, Clock3,
  ExternalLink, PhoneCall, Play, ShieldCheck, Voicemail, XCircle,
} from "lucide-react";
import { SubscriberLayout } from "@/components/SubscriberLayout";
import { useNetworkSections } from "@/hooks/use-portal";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { queryClient } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";

type ResultStatus = "not_started" | "passed" | "failed" | "blocked";
type Service = {
  key: string; configured: boolean; provisioned: boolean | null; state: string; nextStep: string;
  detailState?: "supported" | "unsupported" | "not_applicable";
  unlimited?: boolean; amount?: number | null; unit?: string | null;
  minutes?: number | null; count?: number | null; roamingType?: string | null;
  configuration?: Record<string, unknown>;
};
type TestCase = {
  key: "voicemail" | "wifi_calling"; title: string; serviceKey: string;
  prerequisites: string[];
  steps: Array<{ title: string; instruction: string; expected: string; why: string }>;
};
type Run = {
  id: string; status: string; startedAt: string | null; completedAt: string | null;
  updatedAt: string | null; progress: { completed: number; total: number };
  results: Array<{ caseKey: string; status: ResultStatus; notes: string | null; evidenceReference: string | null; testedAt: string | null }>;
};
type VerificationData = {
  hasSubscription: boolean;
  subscription: { id: number; status: string; planName: string } | null;
  provisioning?: { state: string; lastCheckedAt: string | null; detailSupported: boolean; detailMessage?: string | null };
  baseline: Service[];
  catalog: TestCase[];
  currentRun: Run | null;
  history: Run[];
  nextStep?: string;
  networkBeta?: { href: string; label: string };
};

const ENDPOINT = "/api/v1/me/service-tests";
const SERVICE_NAMES: Record<string, string> = {
  voice: "Voice", sms: "SMS", data: "Data", roaming: "Roaming", lte: "LTE",
  "5g": "5G", hotspot: "Hotspot", voicemail: "Voicemail", wifiCalling: "Wi-Fi calling",
};
const STATE_LABELS: Record<string, string> = {
  configured: "Configured", provisioned: "Provisioned", unavailable: "Unavailable",
  pending: "Provisioning pending", stale: "Provisioning data stale",
  unsupported: "Detailed provisioning unsupported",
  device_verification_required: "Device verification required",
};

function Help({ text }: { text: string }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button type="button" className="text-muted-foreground" aria-label="More information">
          <CircleHelp className="h-4 w-4" />
        </button>
      </TooltipTrigger>
      <TooltipContent className="max-w-xs">{text}</TooltipContent>
    </Tooltip>
  );
}

function stateClass(state: string) {
  if (state === "provisioned") return "border-emerald-300 bg-emerald-50 text-emerald-800";
  if (state === "device_verification_required") return "border-blue-300 bg-blue-50 text-blue-800";
  if (state === "unavailable") return "border-red-300 bg-red-50 text-red-800";
  return "border-amber-300 bg-amber-50 text-amber-800";
}

function configurationLines(service: Service) {
  const lines: string[] = [];
  if (service.unlimited) lines.push("Unlimited");
  if (service.amount != null) lines.push(`${service.amount} ${service.unit ?? "GB"}`);
  if (service.minutes != null) lines.push(`${service.minutes} minutes`);
  if (service.count != null) lines.push(`${service.count} messages`);
  if (service.roamingType) lines.push(service.roamingType.replaceAll("_", " "));
  if (service.configuration) {
    for (const [key, value] of Object.entries(service.configuration)) {
      if (value !== null && value !== undefined) {
        const label = key.replace(/([A-Z])/g, " $1").replace(/^./, (c) => c.toUpperCase());
        lines.push(`${label}: ${typeof value === "boolean" ? value ? "Yes" : "No" : value}`);
      }
    }
  }
  return lines;
}

export default function MeServiceTests() {
  const { settings } = useNetworkSections();
  const { toast } = useToast();
  const [selectedCase, setSelectedCase] = useState<TestCase["key"]>("voicemail");
  const [status, setStatus] = useState<ResultStatus>("not_started");
  const [notes, setNotes] = useState("");
  const [evidence, setEvidence] = useState("");
  const query = useQuery<VerificationData>({ queryKey: [ENDPOINT], retry: false });
  const activeResult = query.data?.currentRun?.results.find((item) => item.caseKey === selectedCase);
  useEffect(() => {
    setStatus(activeResult?.status ?? "not_started");
    setNotes(activeResult?.notes ?? "");
    setEvidence(activeResult?.evidenceReference ?? "");
  }, [selectedCase, activeResult?.status, activeResult?.notes, activeResult?.evidenceReference]);

  const startRun = useMutation({
    mutationFn: async () => {
      const response = await fetch(`${ENDPOINT}/runs`, { method: "POST", credentials: "include" });
      if (!response.ok) throw new Error((await response.json().catch(() => null))?.message ?? "Could not start a run");
      return response.json();
    },
    onSuccess: async () => queryClient.invalidateQueries({ queryKey: [ENDPOINT] }),
    onError: (error: Error) => toast({ title: "Could not start verification", description: error.message, variant: "destructive" }),
  });
  const saveResult = useMutation({
    mutationFn: async () => {
      const runId = query.data?.currentRun?.id;
      if (!runId) throw new Error("Start a run before saving a result.");
      const response = await fetch(`${ENDPOINT}/runs/${runId}/cases/${selectedCase}`, {
        method: "PATCH", credentials: "include", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status, notes: notes || null, evidenceReference: evidence || null }),
      });
      if (!response.ok) throw new Error((await response.json().catch(() => null))?.message ?? "Could not save the result");
      return response.json();
    },
    onSuccess: async () => {
      toast({ title: "Test result saved" });
      await queryClient.invalidateQueries({ queryKey: [ENDPOINT] });
    },
    onError: (error: Error) => toast({ title: "Could not save result", description: error.message, variant: "destructive" }),
  });
  const progress = query.data?.currentRun?.progress;
  const percent = progress ? Math.round((progress.completed / progress.total) * 100) : 0;
  const selected = useMemo(() => query.data?.catalog.find((item) => item.key === selectedCase), [query.data?.catalog, selectedCase]);
  const selectedService = query.data?.baseline.find((item) => item.key === selected?.serviceKey);

  return (
    <SubscriberLayout>
      <div className="space-y-6" data-testid="page-service-tests">
        <header>
          <h1 className="flex items-center gap-2 text-2xl font-bold"><ClipboardCheck className="h-6 w-6 text-primary" />Service Tests</h1>
          <p className="mt-1 text-muted-foreground">Compare the plan baseline with provisioning, then record what works on your device.</p>
        </header>
        {query.isLoading ? <div className="space-y-3">{[1, 2, 3].map((i) => <Skeleton key={i} className="h-28" />)}</div>
        : query.isError ? (
          <Alert variant="destructive"><AlertTriangle className="h-4 w-4" /><AlertTitle>Verification workspace unavailable</AlertTitle><AlertDescription>Try again later. No device behavior has been marked as verified.</AlertDescription></Alert>
        ) : !query.data?.hasSubscription ? (
          <Alert><AlertTriangle className="h-4 w-4" /><AlertTitle>No active wireless subscription</AlertTitle><AlertDescription>{query.data?.nextStep}</AlertDescription></Alert>
        ) : (
          <>
            <Card>
              <CardHeader>
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <div><CardTitle>{query.data.subscription?.planName}</CardTitle><CardDescription>Active subscription · sensitive line identifiers are never shown here.</CardDescription></div>
                  <Badge variant="outline" className={stateClass(query.data.provisioning?.state ?? "pending")}>{STATE_LABELS[query.data.provisioning?.state ?? "pending"]}</Badge>
                </div>
              </CardHeader>
              <CardContent className="space-y-3">
                {query.data.provisioning?.detailSupported === false && (
                  <Alert>
                    <AlertTriangle className="h-4 w-4" />
                    <AlertTitle>Detailed provisioning is not available</AlertTitle>
                    <AlertDescription>{query.data.provisioning.detailMessage} Use the plan as the expected baseline and record only behavior you observe on the device.</AlertDescription>
                  </Alert>
                )}
                <div className="flex items-center justify-between text-sm"><span>{query.data.currentRun ? "Current run progress" : "No unfinished run"}</span><span>{progress ? `${progress.completed} of ${progress.total}` : "0 of 2"}</span></div>
                <Progress value={percent} aria-label={`${percent}% complete`} />
                {!query.data.currentRun && <Button onClick={() => startRun.mutate()} disabled={startRun.isPending}><Play className="mr-2 h-4 w-4" />Start a verification run</Button>}
              </CardContent>
            </Card>

            <Tabs defaultValue="baseline">
              <TabsList className="grid h-auto w-full grid-cols-3">
                <TabsTrigger value="baseline">Baseline</TabsTrigger>
                <TabsTrigger value="guided">Guided checks</TabsTrigger>
                <TabsTrigger value="history">History</TabsTrigger>
              </TabsList>
              <TabsContent value="baseline" className="mt-4">
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {query.data.baseline.filter((service) => SERVICE_NAMES[service.key]).map((service) => {
                    const resultKey = service.key === "wifiCalling" ? "wifi_calling" : service.key;
                    const latest = query.data.history
                      .flatMap((run) => run.results)
                      .find((result) => result.caseKey === resultKey && result.status !== "not_started");
                    return (
                    <Card key={service.key} data-testid={`verification-service-${service.key}`}>
                      <CardHeader className="pb-2">
                        <CardTitle className="flex items-center justify-between gap-2 text-base">
                          {SERVICE_NAMES[service.key]}
                          <Help text="Configured means the plan requests the feature. Provisioning is shown only when feature-level evidence exists. Only your saved device check confirms behavior." />
                        </CardTitle>
                      </CardHeader>
                      <CardContent className="space-y-2 text-sm">
                        <Badge variant="outline">{service.configured ? "Configured" : "Not configured"}</Badge>
                        <Badge variant="outline" className={service.provisioned === true ? stateClass("provisioned") : service.provisioned === null ? stateClass("unsupported") : ""}>
                          {service.provisioned === true ? "Provisioned" : service.provisioned === false ? "Not provisioned" : "Provisioning unknown"}
                        </Badge>
                        <Badge variant="outline" className={stateClass(service.state)}>{STATE_LABELS[service.state] ?? service.state}</Badge>
                        {(service.key === "voicemail" || service.key === "wifiCalling") && (
                          <div className="rounded-md bg-muted/50 p-2 text-xs">
                            <span className="font-medium">Manually verified: </span>
                            <span className="capitalize">{latest ? latest.status : "Not yet"}</span>
                            {latest?.testedAt ? ` · ${new Date(latest.testedAt).toLocaleString()}` : ""}
                          </div>
                        )}
                        {service.detailState === "unsupported" && <p className="text-xs text-amber-700">Detailed plan options are not available. Complete only the device checks you can observe and mark the rest blocked.</p>}
                        {configurationLines(service).map((line) => <div key={line} className="text-muted-foreground">{line}</div>)}
                        <p className="text-xs text-muted-foreground">{service.nextStep}</p>
                      </CardContent>
                    </Card>
                  )})}
                </div>
              </TabsContent>
              <TabsContent value="guided" className="mt-4 space-y-4">
                <div className="grid gap-2 sm:grid-cols-2">
                  {query.data.catalog.map((item) => (
                    <Button key={item.key} variant={selectedCase === item.key ? "default" : "outline"} onClick={() => setSelectedCase(item.key)} className="justify-start">
                      {item.key === "voicemail" ? <Voicemail className="mr-2 h-4 w-4" /> : <PhoneCall className="mr-2 h-4 w-4" />}{item.title}
                    </Button>
                  ))}
                </div>
                {selected && (
                  <Card>
                    <CardHeader><CardTitle>{selected.title} check</CardTitle><CardDescription>Follow the steps, then record your real-device result. The portal does not place or listen to calls.</CardDescription></CardHeader>
                    <CardContent className="space-y-5">
                      {!selectedService?.configured && <Alert variant="destructive"><XCircle className="h-4 w-4" /><AlertTitle>Service disabled</AlertTitle><AlertDescription>This service is not configured. Mark the check blocked and ask an administrator to review the plan.</AlertDescription></Alert>}
                      <section><h3 className="font-semibold">Prerequisites</h3><ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-muted-foreground">{selected.prerequisites.map((item) => <li key={item}>{item}</li>)}</ul></section>
                      <ol className="space-y-3">
                        {selected.steps.map((step, index) => (
                          <li key={step.title} className="rounded-lg border p-4">
                            <div className="flex items-center gap-2 font-semibold"><span>{index + 1}. {step.title}</span><Help text={step.why} /></div>
                            <p className="mt-1 text-sm">{step.instruction}</p>
                            <p className="mt-2 text-sm text-muted-foreground"><strong>Expected:</strong> {step.expected}</p>
                          </li>
                        ))}
                      </ol>
                      {!query.data.currentRun ? <Button onClick={() => startRun.mutate()}>Start run to record results</Button> : (
                        <div className="space-y-3 border-t pt-4">
                          <div>
                            <div id="outcome-label" className="mb-2 text-sm font-medium">Outcome</div>
                            <RadioGroup
                              value={status === "not_started" ? undefined : status}
                              onValueChange={(value) => setStatus(value as ResultStatus)}
                              aria-labelledby="outcome-label"
                              className="grid grid-cols-1 gap-2 sm:grid-cols-3"
                            >
                              {(["passed", "failed", "blocked"] as ResultStatus[]).map((value) => (
                                <label key={value} className="flex cursor-pointer items-center gap-2 rounded-md border p-3 text-sm font-medium capitalize">
                                  <RadioGroupItem value={value} />
                                  {value}
                                </label>
                              ))}
                            </RadioGroup>
                          </div>
                          <div><label className="text-sm font-medium" htmlFor="test-notes">Notes</label><Textarea id="test-notes" value={notes} onChange={(event) => setNotes(event.target.value)} maxLength={4000} placeholder="What happened? Do not include phone numbers or SIM details." /></div>
                          <div><label className="text-sm font-medium" htmlFor="test-evidence">Evidence reference</label><Input id="test-evidence" value={evidence} onChange={(event) => setEvidence(event.target.value)} maxLength={1000} placeholder="Ticket, screenshot filename, or approved reference (no credentials)" /></div>
                          <Button onClick={() => saveResult.mutate()} disabled={status === "not_started" || saveResult.isPending}><ShieldCheck className="mr-2 h-4 w-4" />Save confirmed outcome</Button>
                        </div>
                      )}
                    </CardContent>
                  </Card>
                )}
                {settings && query.data.networkBeta && <Card><CardContent className="flex flex-col gap-3 pt-6 sm:flex-row sm:items-center sm:justify-between"><div><div className="font-medium">Staging network evidence</div><p className="text-sm text-muted-foreground">Review the existing beta status without duplicating or changing its controls here.</p></div><Link href={query.data.networkBeta.href}><Button variant="outline">{query.data.networkBeta.label}<ExternalLink className="ml-2 h-4 w-4" /></Button></Link></CardContent></Card>}
              </TabsContent>
              <TabsContent value="history" className="mt-4 space-y-3">
                {query.data.history.length === 0 ? <p className="text-sm text-muted-foreground">No verification runs yet.</p> : query.data.history.map((run) => (
                  <Card key={run.id}><CardContent className="flex flex-col gap-3 pt-6 sm:flex-row sm:items-center sm:justify-between">
                    <div><div className="flex items-center gap-2 font-medium">{run.status === "completed" ? <CheckCircle2 className="h-4 w-4 text-emerald-600" /> : <Clock3 className="h-4 w-4 text-amber-600" />}{run.status === "completed" ? "Completed" : "In progress"}</div><p className="text-sm text-muted-foreground">{run.startedAt ? new Date(run.startedAt).toLocaleString() : "Time unavailable"} · {run.progress.completed} of {run.progress.total} checks</p></div>
                    <div className="flex flex-wrap gap-2">{run.results.map((result) => <Badge key={result.caseKey} variant="outline" className="capitalize">{result.caseKey.replace("_", " ")}: {result.status.replace("_", " ")}</Badge>)}</div>
                  </CardContent></Card>
                ))}
              </TabsContent>
            </Tabs>
          </>
        )}
      </div>
    </SubscriberLayout>
  );
}