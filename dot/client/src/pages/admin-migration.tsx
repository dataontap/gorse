import { useMemo, useRef, useState, type ReactNode } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import {
  AlertTriangle,
  ArrowLeft,
  Beaker,
  BookOpen,
  CheckCircle2,
  CircleStop,
  Database,
  FileSearch,
  Loader2,
  LockKeyhole,
  Pause,
  Play,
  Plus,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Upload,
  Users,
  Waves,
} from "lucide-react";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { MigrationGovernance } from "@/components/migration-governance";
import { MigrationReasoning } from "@/components/migration-reasoning";
import { MigrationStudies } from "@/components/migration-studies";
import { MigrationMembers } from "@/components/migration-members";
import { MigrationReportDownload } from "@/components/migration-report-download";
import { MigrationSimulation, MigrationSimulationProjectSummaries } from "@/components/migration-simulation";
import { canonicalMigrationJson } from "@shared/migration";

const API = "/api/admin/migration";

type Project = {
  id: string;
  displayOrder?: number | null;
  name: string;
  seedKey?: string | null;
  status?: string;
  environment?: string;
  brandId?: string | null;
  sourceContract?: string;
  targetContract?: string;
  membershipPolicy?: string | null;
  cohortsConfigured?: boolean;
  createdAt?: string;
  updatedAt?: string;
};

type Source = {
  id: string;
  name?: string;
  title?: string;
  sourceType?: string;
  provenance?: string;
  classification?: string;
  version?: string;
  checksum?: string;
  status?: string;
  contractStatus?: string;
  identityJoinability?: string;
  metadata?: { provenance?: string; classification?: string; version?: string; checksum?: string };
  source_type?: string;
  contract_status?: string;
  identity_joinability?: string;
  created_at?: string;
};

type Cohort = {
  id: string;
  name: string;
  status?: string;
  frozenAt?: string | null;
  membershipPolicy?: string;
  sourceWatermark?: string;
  rules?: { requiredAttributes?: string[]; exclusions?: string[]; maxAgeSeconds?: number; filters?: Array<{ attribute: string; type: string; operator: string; value: unknown }> };
  groupingPolicy?: { wholeAccountRequired?: boolean; multiLineBoundary?: string };
  grouping_policy?: { wholeAccountRequired?: boolean; multiLineBoundary?: string };
};

type Wave = {
  id: string;
  name?: string;
  status?: string;
  mode?: string;
  cohortId?: string;
  createdAt?: string;
  stageCounts?: Record<string, number>;
  reconciliationDifferences?: number | string;
  state?: string;
};

type CohortSnapshot = {
  id: string;
  cohortId: string;
  version: number;
  policyVersion: string;
  memberCount: number | string;
  sourceWatermark: string;
};

type ProjectDetail = {
  project: Project;
  sources?: Source[];
  cohorts?: Cohort[];
  waves?: Wave[];
  approvals?: Array<{ id: string; decision?: string; policyVersion?: string; policy_version?: string; createdAt?: string; status?: string }>;
  snapshots?: CohortSnapshot[];
  controlledDocuments?: Array<{ id: string; title?: string; version?: string; checksum?: string; checksum_sha256?: string; classification?: string }>;
  documents?: Array<{ id: string; title?: string; version?: string; checksum?: string; checksum_sha256?: string; classification?: string }>;
  exceptions?: Array<{ id: string; code?: string; status?: string; message?: string; stage?: string; createdAt?: string }>;
};

type Preview = {
  eligible?: number;
  blocked?: number;
  unknown?: number;
  exclusions?: Array<{ reason?: string; count?: number }> | Record<string, number>;
  freshness?: string | { status?: string; observedAt?: string };
};

type ObservabilityEvidenceEvaluation = {
  provider: string;
  snapshotId: string;
  authority: string;
  liveWritesEnabled: boolean;
  evidence: {
    version: string;
    scopeReference: string;
    observedAt: string | null;
    metrics: Array<{
      metricId: string;
      availability: string;
      freshnessSeconds: number | null;
      provenance: string;
      completeness: string;
      measuredAt: string | null;
    }>;
  };
  gate: { outcome: "pass" | "fail" | "unknown"; reasons: string[] };
};

type Runs = {
  waves?: Array<Wave & { stageCounts?: Record<string, number>; reconciliationDifferences?: number | string }>;
  stageCounts?: Record<string, number>;
  reconciliationDifferences?: unknown;
  exceptions?: ProjectDetail["exceptions"];
};

type IngestionJob = {
  id: string;
  state: string;
  rowCount: number;
  acceptedCount: number;
  quarantinedCount: number;
  checkpoint: Record<string, unknown>;
  createdAt?: string;
  updatedAt?: string;
  watermarkVerified: boolean;
};

type ControlledDocument = {
  id: string;
  sourceKey: string | null;
  kind: string;
  title: string;
  version: string;
  checksumSha256: string;
  classification: string;
  lifecycleStatus: "registered" | "under_review" | "approved" | "rejected" | "retired" | "missing";
  reviewedAt: string | null;
  reviewDisposition: string | null;
  approvedSanitizedAt: string | null;
  createdAt: string;
};

const emptyProject = {
  name: "",
  sourceContract: "",
  targetContract: "",
  brandId: "",
  environment: "staging",
  membershipPolicy: "",
};

function messageFrom(error: unknown) {
  return error instanceof Error ? error.message : "Request failed";
}

function formatDate(value?: string | null) {
  if (!value) return "Not recorded";
  const date = new Date(value);
  return Number.isNaN(date.valueOf()) ? value : date.toLocaleString();
}

function contractLabel(value: unknown, fallback: string) {
  if (typeof value === "string") return value;
  if (value && typeof value === "object") {
    const candidate = value as { description?: unknown; system?: unknown };
    if (typeof candidate.description === "string") return candidate.description;
    if (typeof candidate.system === "string") return candidate.system;
  }
  return fallback;
}

function statusVariant(status?: string) {
  if (["approved", "pass", "completed", "scheduled"].includes(status || "")) return "default";
  if (["blocked", "failed", "stopped", "unknown"].includes(status || "")) return "destructive";
  return "secondary";
}

function syntheticEligibleFixture() {
  return [{
    sourceKey: "synthetic-fixture-eligible-001",
    attributes: {
      accountStatus: "active",
      expiryAt: "2030-01-01T00:00:00.000Z",
      accountId: "synthetic-account",
      canonicalAccountId: "synthetic-account",
      osVersion: "17.4",
    },
    provenance: { source: "synthetic-fixture", deviceVerified: true },
    observedAt: new Date().toISOString(),
  }];
}

const typedFilterExample = JSON.stringify([
  { attribute: "geography", type: "string", operator: "in", value: ["mx"] },
  { attribute: "osVersion", type: "string", operator: "equals", value: "17.4" },
]);

async function sha256(value: string) {
  const bytes = new TextEncoder().encode(value);
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function multipartRequest(url: string, form: FormData): Promise<Response> {
  const response = await fetch(url, { method: "POST", body: form, credentials: "include" });
  if (response.ok) return response;
  const text = await response.text();
  let message = text || response.statusText;
  try {
    const body = JSON.parse(text) as { error?: string; message?: string };
    message = body.error || body.message || message;
  } catch { /* raw response text remains the actionable message */ }
  throw new Error(message);
}

function ListEmpty({ children }: { children: ReactNode }) {
  return <div className="rounded-md border border-dashed p-8 text-center text-sm text-muted-foreground">{children}</div>;
}

export default function AdminMigration() {
  const { toast } = useToast();
  const [activeView, setActiveView] = useState("projects");
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const [newProjectOpen, setNewProjectOpen] = useState(false);
  const [projectForm, setProjectForm] = useState(emptyProject);
  const [editProjectOpen, setEditProjectOpen] = useState(false);
  const [editProjectForm, setEditProjectForm] = useState({ ...emptyProject, status: "draft" });
  const [sourceForm, setSourceForm] = useState({ name: "", sourceType: "document", contractStatus: "proposed", identityJoinability: "unresolved", provenance: "", classification: "controlled", version: "", checksum: "" });
  const [cohortForm, setCohortForm] = useState({ name: "", requiredAttributes: "", maxAgeSeconds: "", exclusions: "", filtersJson: "[]", wholeAccountRequired: false, multiLineBoundary: "unknown" });
  const [waveForm, setWaveForm] = useState({ name: "", snapshotId: "", approvalId: "" });
  const [freezeCohortId, setFreezeCohortId] = useState<string | null>(null);
  const [freezeForm, setFreezeForm] = useState({ policyVersion: "", catalogVersion: "", migrationPath: "batch", sourceWatermark: "", groupingApproved: false });
  const [snapshotIds, setSnapshotIds] = useState<Record<string, string>>({});
  const [approvalIds, setApprovalIds] = useState<string[]>([]);
  const [approvalForm, setApprovalForm] = useState({ snapshotId: "", decision: "approved", policyVersion: "", requiredMetricId: "", maxAgeSeconds: "3600", expiresAt: "", rationale: "", evidenceAvailable: "unavailable" });
  const [ingestionForm, setIngestionForm] = useState({ sourceChecksum: "", schemaMapping: "{}", chunkSize: "1000" });
  const [ingestionJobId, setIngestionJobId] = useState<string | null>(null);
  const [completedIngestionJobId, setCompletedIngestionJobId] = useState<string | null>(null);
  const syntheticChunkInput = useRef<HTMLInputElement>(null);
  const controlledDocumentInput = useRef<HTMLInputElement>(null);
  const [controlledDocumentForm, setControlledDocumentForm] = useState({ sourceKey: "", kind: "", title: "", version: "" });
  const [reviewDocumentId, setReviewDocumentId] = useState<string | null>(null);
  const [reviewForm, setReviewForm] = useState({ status: "under_review", disposition: "" });
  const [sanitizeDocumentId, setSanitizeDocumentId] = useState<string | null>(null);
  const [sanitizeForm, setSanitizeForm] = useState({ sanitizedArtifactReference: "", sanitizedChecksumSha256: "" });
  const [rehearsalForm, setRehearsalForm] = useState({ label: "", chunkSize: "100" });
  const [evidenceForm, setEvidenceForm] = useState({ policyVersion: "", metricId: "", maxAgeSeconds: "3600", value: "", unit: "", completeness: "unknown", availability: "unavailable", provider: "observability", version: "v1", scopeReference: "" });
  const [observabilityEvidenceForm, setObservabilityEvidenceForm] = useState({ snapshotId: "", observabilityEvidenceId: "", policyVersion: "", metricId: "", maxAgeSeconds: "3600", scopeReference: "" });
  const [previewCohortId, setPreviewCohortId] = useState<string | null>(null);
  const [previewSourceWatermark, setPreviewSourceWatermark] = useState<string | null>(null);

  const { data: projectsData, isLoading: projectsLoading, error: projectsError } = useQuery<{ projects: Project[] }>({
    queryKey: [API, "projects"],
  });
  const projects = projectsData?.projects ?? [];
  const effectiveProjectId = selectedProjectId ?? projects[0]?.id ?? null;

  const { data: detailData, isLoading: detailLoading, error: detailError } = useQuery<ProjectDetail>({
    queryKey: [API, "projects", effectiveProjectId],
    queryFn: async () => {
      const response = await fetch(`${API}/projects/${effectiveProjectId}`, { credentials: "include" });
      if (!response.ok) throw new Error(await response.text());
      const project = await response.json() as ProjectDetail & Project;
      return {
        project,
        sources: project.sources,
        cohorts: project.cohorts,
        waves: project.waves,
        approvals: project.approvals,
        snapshots: project.snapshots,
        controlledDocuments: project.controlledDocuments,
        exceptions: project.exceptions,
      };
    },
    enabled: !!effectiveProjectId,
  });
  const detail = detailData;
  const selectedProject = detail?.project ?? projects.find((project) => project.id === effectiveProjectId);
  const cohorts = detail?.cohorts ?? [];
  const waves = detail?.waves ?? [];
  const persistedSnapshots = detail?.snapshots ?? [];
  const availableSnapshots: CohortSnapshot[] = [
    ...persistedSnapshots,
    ...Object.entries(snapshotIds)
      .filter(([, snapshotId]) => !persistedSnapshots.some((snapshot) => snapshot.id === snapshotId))
      .map(([cohortId, id]) => ({
        id, cohortId, version: 0, policyVersion: "Saving…", memberCount: "pending", sourceWatermark: "",
      })),
  ];
  const snapshotsByCohort = new Map<string, CohortSnapshot>();
  for (const snapshot of availableSnapshots) {
    if (!snapshotsByCohort.has(snapshot.cohortId)) snapshotsByCohort.set(snapshot.cohortId, snapshot);
  }
  const availableApprovals: Array<{ id: string; decision?: string; policyVersion?: string; policy_version?: string }> = [
    ...(detail?.approvals ?? []),
    ...approvalIds
      .filter((id) => !(detail?.approvals ?? []).some((approval) => approval.id === id))
      .map((id) => ({ id })),
  ];

  const { data: preview, isFetching: previewLoading } = useQuery<Preview>({
    queryKey: [API, "projects", effectiveProjectId, "cohorts", previewCohortId, "preview", previewSourceWatermark],
    queryFn: async () => {
      const response = await fetch(`${API}/projects/${effectiveProjectId}/cohorts/${previewCohortId}/preview?${new URLSearchParams({ sourceWatermark: previewSourceWatermark! })}`, { credentials: "include" });
      if (!response.ok) throw new Error(await response.text());
      return response.json();
    },
    enabled: !!effectiveProjectId && !!previewCohortId && !!previewSourceWatermark && activeView === "cohorts",
  });
  const { data: ingestionsData } = useQuery<{ ingestions: IngestionJob[] }>({
    queryKey: [API, "projects", effectiveProjectId, "ingestions"],
    queryFn: async () => {
      const response = await fetch(`${API}/projects/${effectiveProjectId}/ingestions`, { credentials: "include" });
      if (!response.ok) throw new Error(await response.text());
      return response.json();
    },
    enabled: !!effectiveProjectId,
  });
  const completedIngestions = (ingestionsData?.ingestions ?? []).filter((job) => job.watermarkVerified);

  const { data: runsData, isLoading: runsLoading } = useQuery<Runs>({
    queryKey: [API, "projects", effectiveProjectId, "runs"],
    queryFn: async () => {
      const response = await fetch(`${API}/projects/${effectiveProjectId}/runs`, { credentials: "include" });
      if (!response.ok) throw new Error(await response.text());
      return response.json();
    },
    enabled: !!effectiveProjectId && (activeView === "runs" || activeView === "exceptions"),
  });

  const { data: providersData } = useQuery<{ evidence: Array<{ name?: string; availability?: string; version?: string; status?: string }>; adapters: Array<{ name?: string; availability?: string; version?: string; status?: string }> }>({
    queryKey: [API, "providers"],
    enabled: activeView === "evidence",
  });
  const { data: controlledDocumentsData, isLoading: controlledDocumentsLoading, error: controlledDocumentsError } = useQuery<{ data: ControlledDocument[] }>({
    queryKey: [API, "projects", effectiveProjectId, "controlled-documents"],
    queryFn: async () => {
      const response = await fetch(`${API}/projects/${effectiveProjectId}/controlled-documents`, { credentials: "include" });
      if (!response.ok) throw new Error(await response.text());
      return response.json();
    },
    enabled: !!effectiveProjectId && activeView === "knowledge",
  });

  const invalidateProject = () => {
    queryClient.invalidateQueries({ queryKey: [API, "projects"] });
    if (effectiveProjectId) queryClient.invalidateQueries({ queryKey: [API, "projects", effectiveProjectId] });
  };
  const invalidateIngestions = () => {
    if (effectiveProjectId) queryClient.invalidateQueries({ queryKey: [API, "projects", effectiveProjectId, "ingestions"] });
  };
  const invalidateControlledDocuments = () => {
    if (effectiveProjectId) queryClient.invalidateQueries({ queryKey: [API, "projects", effectiveProjectId, "controlled-documents"] });
    invalidateProject();
  };

  const createProject = useMutation({
    mutationFn: async () => {
      const response = await apiRequest("POST", `${API}/projects`, {
        name: projectForm.name.trim(),
        sourceContract: { description: projectForm.sourceContract.trim(), status: "proposed" },
        targetContract: { description: projectForm.targetContract.trim(), status: "proposed" },
        brandId: projectForm.brandId.trim() || undefined,
        environment: projectForm.environment,
        membershipPolicy: projectForm.membershipPolicy.trim() || undefined,
      });
      return response.json() as Promise<Project>;
    },
    onSuccess: (created) => {
      toast({ title: "Draft project created", description: "No cohort, population, or live action was created." });
      setNewProjectOpen(false);
      setProjectForm(emptyProject);
      setSelectedProjectId(created.id);
      queryClient.invalidateQueries({ queryKey: [API, "projects"] });
    },
    onError: (error) => toast({ title: "Could not create project", description: messageFrom(error), variant: "destructive" }),
  });

  const updateProject = useMutation({
    mutationFn: () => apiRequest("PATCH", `${API}/projects/${effectiveProjectId}`, {
      name: editProjectForm.name.trim(),
      sourceContract: { description: editProjectForm.sourceContract.trim(), status: "proposed" },
      targetContract: { description: editProjectForm.targetContract.trim(), status: "proposed" },
      membershipPolicy: editProjectForm.membershipPolicy.trim() || undefined,
      brandId: editProjectForm.brandId.trim() || null,
      environment: editProjectForm.environment,
      status: editProjectForm.status,
    }),
    onSuccess: () => {
      toast({ title: "Project planning details saved", description: "The project remains planning-only; live writes are still disabled." });
      setEditProjectOpen(false);
      invalidateProject();
    },
    onError: (error) => toast({ title: "Could not update project", description: messageFrom(error), variant: "destructive" }),
  });

  const addSource = useMutation({
    mutationFn: () => apiRequest("POST", `${API}/projects/${effectiveProjectId}/sources`, {
      name: sourceForm.name.trim(),
      sourceType: sourceForm.sourceType,
      contractStatus: sourceForm.contractStatus,
      identityJoinability: sourceForm.identityJoinability,
      metadata: {
        provenance: sourceForm.provenance.trim(),
        classification: sourceForm.classification,
        version: sourceForm.version.trim() || undefined,
        checksum: sourceForm.checksum.trim() || undefined,
      },
    }),
    onSuccess: () => {
      toast({ title: "Controlled source registered", description: "Only metadata is stored in this workspace response." });
      setSourceForm({ name: "", sourceType: "document", contractStatus: "proposed", identityJoinability: "unresolved", provenance: "", classification: "controlled", version: "", checksum: "" });
      invalidateProject();
    },
    onError: (error) => toast({ title: "Could not register source", description: messageFrom(error), variant: "destructive" }),
  });

  const uploadControlledDocument = useMutation({
    mutationFn: async (file: File) => {
      const form = new FormData();
      form.set("file", file);
      form.set("sourceKey", controlledDocumentForm.sourceKey.trim());
      form.set("kind", controlledDocumentForm.kind.trim());
      form.set("title", controlledDocumentForm.title.trim());
      form.set("version", controlledDocumentForm.version.trim());
      const response = await multipartRequest(`${API}/projects/${effectiveProjectId}/controlled-documents`, form);
      return response.json() as Promise<{ data: ControlledDocument }>;
    },
    onSuccess: () => {
      toast({ title: "Controlled document uploaded", description: "The file is held in the Owner-only private store; its checksum was calculated server-side." });
      setControlledDocumentForm({ sourceKey: "", kind: "", title: "", version: "" });
      invalidateControlledDocuments();
    },
    onError: (error) => toast({ title: "Controlled document upload failed", description: messageFrom(error), variant: "destructive" }),
  });

  const reviewControlledDocument = useMutation({
    mutationFn: () => apiRequest("POST", `${API}/projects/${effectiveProjectId}/controlled-documents/${reviewDocumentId}/review`, {
      status: reviewForm.status,
      disposition: reviewForm.disposition.trim(),
    }),
    onSuccess: () => {
      toast({ title: "Controlled document review recorded" });
      setReviewDocumentId(null);
      setReviewForm({ status: "under_review", disposition: "" });
      invalidateControlledDocuments();
    },
    onError: (error) => toast({ title: "Review could not be recorded", description: messageFrom(error), variant: "destructive" }),
  });

  const approveSanitizedKnowledge = useMutation({
    mutationFn: () => apiRequest("POST", `${API}/projects/${effectiveProjectId}/controlled-documents/${sanitizeDocumentId}/sanitized-approvals`, {
      sanitizedArtifactReference: sanitizeForm.sanitizedArtifactReference.trim(),
      sanitizedChecksumSha256: sanitizeForm.sanitizedChecksumSha256.trim(),
    }),
    onSuccess: () => {
      toast({ title: "Sanitized knowledge approval recorded", description: "This does not expose source document contents to tools or agents." });
      setSanitizeDocumentId(null);
      setSanitizeForm({ sanitizedArtifactReference: "", sanitizedChecksumSha256: "" });
      invalidateControlledDocuments();
    },
    onError: (error) => toast({ title: "Sanitized knowledge was not approved", description: messageFrom(error), variant: "destructive" }),
  });

  const createCohort = useMutation({
    mutationFn: () => {
      let filters: unknown;
      try {
        filters = JSON.parse(cohortForm.filtersJson || "[]");
      } catch {
        throw new Error("Typed filters must be valid JSON.");
      }
      if (!Array.isArray(filters)) throw new Error("Typed filters must be a JSON array.");
      return apiRequest("POST", `${API}/projects/${effectiveProjectId}/cohorts`, {
        name: cohortForm.name.trim(),
        rules: {
          requiredAttributes: cohortForm.requiredAttributes.split(",").map((value) => value.trim()).filter(Boolean),
          maxAgeSeconds: cohortForm.maxAgeSeconds ? Number(cohortForm.maxAgeSeconds) : undefined,
          exclusions: cohortForm.exclusions.split(",").map((value) => value.trim()).filter(Boolean),
          filters,
        },
        groupingPolicy: {
          wholeAccountRequired: cohortForm.wholeAccountRequired,
          multiLineBoundary: cohortForm.multiLineBoundary,
        },
      });
    },
    onSuccess: () => {
      toast({ title: "Cohort definition created", description: "It has no members until an explicit, approved selection is frozen." });
      setCohortForm({ name: "", requiredAttributes: "", maxAgeSeconds: "", exclusions: "", filtersJson: "[]", wholeAccountRequired: false, multiLineBoundary: "unknown" });
      invalidateProject();
    },
    onError: (error) => toast({ title: "Could not create cohort", description: messageFrom(error), variant: "destructive" }),
  });

  const freezeCohort = useMutation({
    mutationFn: async () => {
      if (!freezeCohortId) throw new Error("Choose a cohort to freeze.");
      const response = await apiRequest("POST", `${API}/projects/${effectiveProjectId}/cohorts/${freezeCohortId}/freeze`, {
        policyVersion: freezeForm.policyVersion.trim(),
        catalogVersion: freezeForm.catalogVersion.trim() || null,
        migrationPath: freezeForm.migrationPath,
        sourceWatermark: freezeForm.sourceWatermark.trim(),
        groupingApproved: freezeForm.groupingApproved,
      });
      return response.json() as Promise<{ snapshotId: string }>;
    },
    onSuccess: (result) => {
      if (freezeCohortId) setSnapshotIds((current) => ({ ...current, [freezeCohortId]: result.snapshotId }));
      toast({ title: "Cohort snapshot frozen", description: "The snapshot is immutable and can be used for a dry-run wave." });
      setFreezeCohortId(null);
      setFreezeForm({ policyVersion: "", catalogVersion: "", migrationPath: "batch", sourceWatermark: "", groupingApproved: false });
      invalidateProject();
    },
    onError: (error) => toast({ title: "Cohort cannot be frozen", description: messageFrom(error), variant: "destructive" }),
  });

  const createWave = useMutation({
    mutationFn: () => apiRequest("POST", `${API}/projects/${effectiveProjectId}/waves`, {
      snapshotId: waveForm.snapshotId,
      approvalId: waveForm.approvalId || undefined,
      controls: waveForm.name.trim() ? { label: waveForm.name.trim() } : {},
    }),
    onSuccess: () => {
      toast({ title: "Dry-run wave created", description: "Live-write waves are unavailable." });
      setWaveForm({ name: "", snapshotId: "", approvalId: "" });
      invalidateProject();
    },
    onError: (error) => toast({ title: "Could not create wave", description: messageFrom(error), variant: "destructive" }),
  });

  const controlWave = useMutation({
    mutationFn: ({ waveId, action }: { waveId: string; action: "schedule" | "pause" | "resume" | "stop" }) =>
      apiRequest("POST", `${API}/projects/${effectiveProjectId}/waves/${waveId}/${action}`, action === "schedule" ? { mode: "dry_run" } : {}),
    onSuccess: (_, { action }) => {
      toast({ title: `Wave ${action} request recorded` });
      invalidateProject();
    },
    onError: (error) => toast({ title: "Wave control blocked", description: messageFrom(error), variant: "destructive" }),
  });

  const addApproval = useMutation({
    mutationFn: async () => {
      const response = await apiRequest("POST", `${API}/projects/${effectiveProjectId}/approvals`, {
      snapshotId: approvalForm.snapshotId.trim() || null,
      decision: approvalForm.decision,
      policy: {
        version: approvalForm.policyVersion.trim(),
        requiredMetrics: [{ metricId: approvalForm.requiredMetricId.trim(), maxAgeSeconds: Number(approvalForm.maxAgeSeconds) }],
      },
      evidence: approvalForm.evidenceAvailable === "synthetic" ? {
        provider: "synthetic-fixture",
        version: "v1",
        scopeReference: `synthetic:${approvalForm.snapshotId.trim()}`,
        observedAt: new Date().toISOString(),
        metrics: [{
          metricId: approvalForm.requiredMetricId.trim(), value: 1, unit: "count", denominator: null,
          measuredAt: new Date().toISOString(), provenance: "explicit synthetic dry-run fixture", completeness: "complete",
          freshnessSeconds: 0, availability: "available",
        }],
      } : null,
      expiresAt: new Date(approvalForm.expiresAt).toISOString(),
        rationale: approvalForm.rationale.trim(),
      });
      return response.json() as Promise<{ id: string }>;
    },
    onSuccess: (result) => {
      setApprovalIds((ids) => [...ids, result.id]);
      toast({ title: "Owner decision recorded", description: "Missing or stale evidence remains a blocking unknown gate." });
      setApprovalForm({ snapshotId: "", decision: "approved", policyVersion: "", requiredMetricId: "", maxAgeSeconds: "3600", expiresAt: "", rationale: "", evidenceAvailable: "unavailable" });
      invalidateProject();
    },
    onError: (error) => toast({ title: "Approval could not be recorded", description: messageFrom(error), variant: "destructive" }),
  });

  const registerIngestion = useMutation({
    mutationFn: async () => {
      let schemaMapping: unknown;
      try {
        schemaMapping = JSON.parse(ingestionForm.schemaMapping || "{}");
      } catch {
        throw new Error("Schema mapping must be valid JSON.");
      }
      const response = await apiRequest("POST", `${API}/projects/${effectiveProjectId}/ingestions`, {
        sourceChecksum: ingestionForm.sourceChecksum.trim(),
        schemaMapping,
        chunkSize: Number(ingestionForm.chunkSize),
      });
      return response.json() as Promise<{ id: string; reused?: boolean }>;
    },
    onSuccess: (result) => {
      setIngestionJobId(result.id);
      setCompletedIngestionJobId(null);
      toast({ title: result.reused ? "Existing ingestion job resumed" : "Ingestion job registered", description: "Upload only explicitly synthetic chunks; no identity or service is created." });
      invalidateProject();
      invalidateIngestions();
    },
    onError: (error) => toast({ title: "Ingestion registration failed", description: messageFrom(error), variant: "destructive" }),
  });

  const uploadSyntheticChunk = useMutation({
    mutationFn: async (file: File) => {
      if (!ingestionJobId) throw new Error("Register an ingestion job before uploading a chunk.");
      const text = await file.text();
      let records: unknown;
      try {
        records = JSON.parse(text);
      } catch {
        throw new Error("The synthetic chunk file must contain a JSON array.");
      }
      if (!Array.isArray(records) || records.length === 0 || records.length > 10_000) {
        throw new Error("A synthetic chunk must contain between 1 and 10,000 rows.");
      }
      // Hash the parsed records' canonical JSON representation, exactly as the
      // server does. Formatting and whitespace in the uploaded JSON cannot
      // cause a checksum mismatch.
      const checksumSha256 = await sha256(canonicalMigrationJson(records));
      const response = await apiRequest("POST", `${API}/projects/${effectiveProjectId}/ingestions/${ingestionJobId}/chunks`, {
        synthetic: true,
        chunkToken: `${file.name.slice(0, 80)}-${checksumSha256.slice(0, 24)}`,
        checksumSha256,
        complete: true,
        records,
      });
      return response.json() as Promise<{ id: string; state: string; accepted: number; quarantined: number; replayed: boolean }>;
    },
    onSuccess: (result) => {
      if (result.state === "completed") {
        setCompletedIngestionJobId(result.id);
        setFreezeForm((current) => ({ ...current, sourceWatermark: result.id }));
      }
      toast({ title: result.replayed ? "Synthetic chunk replayed" : "Synthetic chunk accepted", description: result.state === "completed" ? "The completed ingestion checkpoint is now the only watermark offered when freezing a cohort." : "The chunk was recorded with a stable token; replay is idempotent and invalid rows quarantine." });
      invalidateProject();
      invalidateIngestions();
    },
    onError: (error) => toast({ title: "Synthetic chunk upload failed", description: messageFrom(error), variant: "destructive" }),
  });

  const createRehearsal = useMutation({
    mutationFn: () => apiRequest("POST", `${API}/projects/${effectiveProjectId}/rehearsals`, {
      syntheticRecords: Number(rehearsalForm.chunkSize),
    }),
    onSuccess: () => {
      toast({ title: "Synthetic rehearsal queued", description: "No production identities, services, or provider calls are created." });
      setRehearsalForm({ label: "", chunkSize: "100" });
      invalidateProject();
    },
    onError: (error) => toast({ title: "Rehearsal could not be queued", description: messageFrom(error), variant: "destructive" }),
  });

  const evaluateEvidence = useMutation({
    mutationFn: () => apiRequest("POST", `${API}/reasoning/migration-control`, {
      projectId: effectiveProjectId,
      mode: "dry_run",
      policy: {
        version: evidenceForm.policyVersion.trim(),
        requiredMetrics: [{ metricId: evidenceForm.metricId.trim(), maxAgeSeconds: Number(evidenceForm.maxAgeSeconds) }],
      },
      evidence: evidenceForm.availability === "available" ? {
        provider: evidenceForm.provider.trim(),
        version: evidenceForm.version.trim(),
        scopeReference: evidenceForm.scopeReference.trim(),
        observedAt: new Date().toISOString(),
        metrics: [{
          metricId: evidenceForm.metricId.trim(), value: evidenceForm.value.trim() === "" ? null : Number(evidenceForm.value),
          unit: evidenceForm.unit.trim() || "count", denominator: null, measuredAt: new Date().toISOString(),
          provenance: "owner-submitted evidence metadata", completeness: evidenceForm.completeness,
          freshnessSeconds: 0, availability: evidenceForm.availability,
        }],
      } : null,
    }),
    onSuccess: () => {
      toast({ title: "Evidence gate evaluated", description: "The observation-only result cannot approve, resume, or execute migration work." });
      invalidateProject();
    },
    onError: (error) => toast({ title: "Evidence gate remains blocked", description: messageFrom(error), variant: "destructive" }),
  });

  const evaluateObservabilityEvidence = useMutation<ObservabilityEvidenceEvaluation>({
    mutationFn: async () => {
      const response = await apiRequest(
        "POST",
        `${API}/projects/${effectiveProjectId}/snapshots/${observabilityEvidenceForm.snapshotId}/observability-evidence/evaluate`,
        {
          observabilityEvidenceId: observabilityEvidenceForm.observabilityEvidenceId.trim(),
          policy: {
            version: observabilityEvidenceForm.policyVersion.trim(),
            provider: "observability",
            scopeReference: observabilityEvidenceForm.scopeReference.trim(),
            requiredMetrics: [{
              metricId: observabilityEvidenceForm.metricId.trim(),
              maxAgeSeconds: Number(observabilityEvidenceForm.maxAgeSeconds),
            }],
          },
        },
      );
      return response.json();
    },
    onSuccess: () => toast({
      title: "Observability evidence evaluated",
      description: "This Owner-only producer read is observation-only and cannot approve, resume, or execute migration work.",
    }),
    onError: (error) => toast({ title: "Observability evidence could not be evaluated", description: messageFrom(error), variant: "destructive" }),
  });

  const syntheticFixtureText = JSON.stringify(syntheticEligibleFixture(), null, 2);
  const copySyntheticFixture = async () => {
    try {
      if (!navigator.clipboard) throw new Error("Clipboard access is unavailable in this browser.");
      await navigator.clipboard.writeText(JSON.stringify(syntheticEligibleFixture(), null, 2));
      toast({ title: "Synthetic fixture copied", description: "Paste it into a JSON file, then select that file to upload. Nothing was imported automatically." });
    } catch (error) {
      toast({ title: "Fixture could not be copied", description: messageFrom(error), variant: "destructive" });
    }
  };
  const downloadSyntheticFixture = () => {
    const blob = new Blob([JSON.stringify(syntheticEligibleFixture(), null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "synthetic-eligible-fixture.json";
    link.click();
    URL.revokeObjectURL(url);
    toast({ title: "Synthetic fixture downloaded", description: "Choose the downloaded file to upload; it was not imported automatically." });
  };
  const selectedWatermarkIsAvailable = completedIngestions.some((job) => job.id === freezeForm.sourceWatermark) ||
    freezeForm.sourceWatermark === completedIngestionJobId;
  const previewUsesSelectedWatermark = previewCohortId === freezeCohortId &&
    previewSourceWatermark === freezeForm.sourceWatermark;

  const exclusionRows = useMemo(() => {
    if (!preview?.exclusions) return [];
    return Array.isArray(preview.exclusions)
      ? preview.exclusions.map((item) => [item.reason ?? "Unspecified", item.count ?? 0])
      : Object.entries(preview.exclusions);
  }, [preview]);

  const selectProject = (projectId: string) => {
    setSelectedProjectId(projectId);
    setIngestionJobId(null);
    setCompletedIngestionJobId(null);
    setPreviewCohortId(null);
    setPreviewSourceWatermark(null);
    setSnapshotIds({});
    setApprovalIds([]);
    setWaveForm({ name: "", snapshotId: "", approvalId: "" });
    setObservabilityEvidenceForm({ snapshotId: "", observabilityEvidenceId: "", policyVersion: "", metricId: "", maxAgeSeconds: "3600", scopeReference: "" });
    setFreezeForm((current) => ({ ...current, sourceWatermark: "" }));
  };

  const projectPicker = (
    <div className="flex flex-wrap gap-2">
      {projects.map((project) => (
        <Button
          key={project.id}
          variant={project.id === effectiveProjectId ? "default" : "outline"}
          size="sm"
          onClick={() => selectProject(project.id)}
          data-testid={`migration-project-${project.id}`}
        >
          {project.name}
        </Button>
      ))}
    </div>
  );

  return (
    <div className="min-h-screen bg-background" data-testid="page-admin-migration">
      <header className="border-b border-border bg-card">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-4 px-4 py-5">
          <div className="flex items-start gap-3">
            <Link href="/admin"><Button variant="ghost" size="icon" aria-label="Back to Admin"><ArrowLeft className="h-4 w-4" /></Button></Link>
            <div>
              <div className="mb-1 flex items-center gap-2 text-xs font-medium uppercase tracking-[0.16em] text-muted-foreground">
                <LockKeyhole className="h-3.5 w-3.5" /> Owner control plane
              </div>
              <h1 className="text-2xl font-bold tracking-tight">Migration workspace</h1>
              <p className="mt-1 max-w-3xl text-sm text-muted-foreground">
                Controlled cohort planning and rehearsals. Planning works without provider certification; live migration does not.
              </p>
            </div>
          </div>
          <Badge variant="outline" className="gap-1.5 border-amber-300 text-amber-800 dark:text-amber-300"><LockKeyhole className="h-3.5 w-3.5" /> Owner only</Badge>
        </div>
      </header>

      <main className="mx-auto max-w-7xl space-y-5 px-4 py-6">
        <Alert className="border-amber-300 bg-amber-50/50 dark:bg-amber-950/15">
          <ShieldAlert className="h-4 w-4" />
          <AlertTitle>Live certification unavailable</AlertTitle>
          <AlertDescription>
            BOSS/Kloudville adapters and required evidence are not certified for live writes. Schedule supports dry-run only; pause and stop fence new dispatch but never cancel accepted provider work.
          </AlertDescription>
        </Alert>

        {projectsError && <Alert variant="destructive"><AlertTriangle className="h-4 w-4" /><AlertTitle>Projects could not load</AlertTitle><AlertDescription>{messageFrom(projectsError)}</AlertDescription></Alert>}
        {detailError && <Alert variant="destructive"><AlertTriangle className="h-4 w-4" /><AlertTitle>Project details could not load</AlertTitle><AlertDescription>{messageFrom(detailError)}</AlertDescription></Alert>}

        <Tabs value={activeView} onValueChange={setActiveView}>
          <TabsList className="h-auto w-full justify-start overflow-x-auto">
            <TabsTrigger value="projects"><Database className="mr-1.5 h-4 w-4" />Projects</TabsTrigger>
            <TabsTrigger value="knowledge"><BookOpen className="mr-1.5 h-4 w-4" />Knowledge</TabsTrigger>
            <TabsTrigger value="sources"><FileSearch className="mr-1.5 h-4 w-4" />Sources</TabsTrigger>
            <TabsTrigger value="cohorts"><Users className="mr-1.5 h-4 w-4" />Cohorts</TabsTrigger>
            <TabsTrigger value="rehearsals"><Beaker className="mr-1.5 h-4 w-4" />Rehearsals</TabsTrigger>
            <TabsTrigger value="runs"><Waves className="mr-1.5 h-4 w-4" />Runs</TabsTrigger>
            <TabsTrigger value="exceptions"><AlertTriangle className="mr-1.5 h-4 w-4" />Exceptions</TabsTrigger>
            <TabsTrigger value="evidence"><ShieldCheck className="mr-1.5 h-4 w-4" />Evidence</TabsTrigger>
          </TabsList>

          <TabsContent value="projects" className="space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div><h2 className="text-lg font-semibold">Scoped projects</h2><p className="text-sm text-muted-foreground">Draft projects are not a migration authorization or execution order.</p></div>
              <Button onClick={() => setNewProjectOpen(true)} data-testid="button-create-migration-project"><Plus className="mr-1.5 h-4 w-4" />Custom project</Button>
            </div>
            {projectsLoading ? <div className="flex justify-center py-16"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div> : projects.length === 0 ? (
              <ListEmpty>No migration projects are available yet. Create a custom draft project to begin controlled planning.</ListEmpty>
             ) : (
               <>
               <div className="grid gap-4 md:grid-cols-2">
                {projects.map((project) => (
                  <Card key={project.id} className={project.id === effectiveProjectId ? "border-primary" : ""} data-testid={`card-migration-project-${project.id}`}>
                    <CardHeader className="pb-3">
                      <div className="flex items-start justify-between gap-3">
                        <div><CardTitle className="text-lg">{project.displayOrder ? `${project.displayOrder}. ` : ""}{project.name}</CardTitle><CardDescription>{contractLabel(project.sourceContract, "Source contract pending")} → {contractLabel(project.targetContract, "Target contract pending")}</CardDescription></div>
                        <Badge variant={statusVariant(project.status)}>{project.status || "draft"}</Badge>
                      </div>
                    </CardHeader>
                    <CardContent className="space-y-3">
                      <div className="flex flex-wrap gap-2 text-xs text-muted-foreground">
                        <span>Environment: {project.environment || "not set"}</span>
                        {project.brandId && <span>Brand: {project.brandId}</span>}
                      </div>
                      {!project.cohortsConfigured && <div className="rounded bg-muted px-3 py-2 text-sm"><Users className="mr-1.5 inline h-4 w-4 text-amber-600" />No configured cohorts — no operational population is assigned.</div>}
                      <div className="flex flex-wrap gap-2"><Button variant="outline" size="sm" onClick={() => selectProject(project.id)}>Open workspace</Button><Link href={`/admin/boss-diagnostics?${new URLSearchParams({ mode: "project", projectId: project.id }).toString()}`}><Button variant="outline" size="sm" data-testid={`link-project-diagnostics-${project.id}`}>View diagnostics</Button></Link><Button variant="ghost" size="sm" onClick={() => { selectProject(project.id); setEditProjectForm({ name: project.name, sourceContract: contractLabel(project.sourceContract, ""), targetContract: contractLabel(project.targetContract, ""), brandId: project.brandId || "", environment: project.environment || "staging", membershipPolicy: project.membershipPolicy || "", status: project.status || "draft" }); setEditProjectOpen(true); }}>Edit planning details</Button></div>
                      <MigrationReportDownload projectId={project.id} projectName={project.name} />
                    </CardContent>
                  </Card>
                ))}
               </div>
             <MigrationSimulationProjectSummaries
               projects={projects.map((project) => ({ id: project.id, name: project.name, seedKey: project.seedKey }))}
               selectedProjectId={effectiveProjectId}
               onSelectProject={selectProject}
             />
             {effectiveProjectId && selectedProject && selectedProject.seedKey && <MigrationSimulation key={effectiveProjectId} projectId={effectiveProjectId} projectName={selectedProject.name} />}
               </>
            )}
            {effectiveProjectId && <MigrationGovernance projectId={effectiveProjectId} />}
          </TabsContent>

          <TabsContent value="knowledge" className="space-y-5">
            {projectPicker}
            {controlledDocumentsError && <Alert variant="destructive"><AlertTriangle className="h-4 w-4" /><AlertTitle>Controlled documents could not load</AlertTitle><AlertDescription>{messageFrom(controlledDocumentsError)}</AlertDescription></Alert>}
            {!effectiveProjectId ? <ListEmpty>Select a project first.</ListEmpty> : <div className="grid gap-5 lg:grid-cols-5">
              <Card className="lg:col-span-3"><CardHeader><CardTitle>Controlled document lifecycle</CardTitle><CardDescription>Metadata is audited and visible only to Owners. Attachments are private and are only streamed for a deliberate Owner review; no private path or source bytes appear in the list.</CardDescription></CardHeader>
                <CardContent className="space-y-3">
                  {controlledDocumentsLoading ? <Loader2 className="h-5 w-5 animate-spin" /> : (controlledDocumentsData?.data ?? []).length === 0 ? <ListEmpty>No controlled documents are registered for this project.</ListEmpty> : (controlledDocumentsData?.data ?? []).map((document) => (
                    <div key={document.id} className="rounded-md border p-3"><div className="flex flex-wrap items-start justify-between gap-3"><div><p className="font-medium">{document.title}</p><p className="text-xs text-muted-foreground">{document.kind} · source key {document.sourceKey || "not recorded"} · version {document.version}</p><p className="mt-1 break-all text-xs text-muted-foreground">SHA-256 {document.checksumSha256}</p></div><div className="flex flex-wrap gap-2"><Badge variant={statusVariant(document.lifecycleStatus)}>{document.lifecycleStatus}</Badge><Badge variant="outline">{document.classification}</Badge></div></div><p className="mt-2 text-xs text-muted-foreground">Reviewed: {formatDate(document.reviewedAt)}{document.reviewDisposition ? ` · disposition: ${document.reviewDisposition}` : ""} · sanitized approval: {formatDate(document.approvedSanitizedAt)}</p><div className="mt-3 flex flex-wrap gap-2"><a className="inline-flex h-8 items-center justify-center rounded-md border border-input bg-background px-3 text-xs font-medium shadow-sm hover:bg-accent hover:text-accent-foreground" href={`${API}/projects/${effectiveProjectId}/controlled-documents/${document.id}/attachment`}>Review attachment</a><Button size="sm" variant="outline" onClick={() => { setReviewDocumentId(document.id); setReviewForm({ status: document.lifecycleStatus === "registered" ? "under_review" : document.lifecycleStatus, disposition: document.reviewDisposition || "" }); }}>Record review</Button>{document.lifecycleStatus === "approved" && <Button size="sm" variant="outline" onClick={() => setSanitizeDocumentId(document.id)}>Approve sanitized knowledge</Button>}</div></div>
                  ))}
                </CardContent>
              </Card>
              <Card className="lg:col-span-2"><CardHeader><CardTitle>Upload controlled document</CardTitle><CardDescription>PDF and Office attachments only, up to 25 MB. The server calculates the checksum and stores the file in a non-public Owner-only location.</CardDescription></CardHeader><CardContent className="space-y-3"><div><Label>Source key</Label><Input value={controlledDocumentForm.sourceKey} onChange={(e) => setControlledDocumentForm({ ...controlledDocumentForm, sourceKey: e.target.value })} placeholder="melissa-architecture" /></div><div><Label>Document kind</Label><Input value={controlledDocumentForm.kind} onChange={(e) => setControlledDocumentForm({ ...controlledDocumentForm, kind: e.target.value })} placeholder="architecture" /></div><div><Label>Title</Label><Input value={controlledDocumentForm.title} onChange={(e) => setControlledDocumentForm({ ...controlledDocumentForm, title: e.target.value })} placeholder="Migration architecture" /></div><div><Label>Version</Label><Input value={controlledDocumentForm.version} onChange={(e) => setControlledDocumentForm({ ...controlledDocumentForm, version: e.target.value })} placeholder="v1.0" /></div><input ref={controlledDocumentInput} type="file" accept=".pdf,.doc,.docx,.ppt,.pptx,.xlsx,.csv,application/pdf,application/msword,text/csv" className="sr-only" onChange={(event) => { const file = event.target.files?.[0]; if (file) uploadControlledDocument.mutate(file); event.target.value = ""; }} /><Button className="w-full" onClick={() => controlledDocumentInput.current?.click()} disabled={!controlledDocumentForm.sourceKey.trim() || !controlledDocumentForm.kind.trim() || !controlledDocumentForm.title.trim() || !controlledDocumentForm.version.trim() || uploadControlledDocument.isPending}>{uploadControlledDocument.isPending ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <Upload className="mr-1.5 h-4 w-4" />}{uploadControlledDocument.isPending ? "Uploading…" : "Choose and upload attachment"}</Button></CardContent></Card>
            </div>}
          </TabsContent>

          <TabsContent value="sources" className="space-y-5">
            {projectPicker}
            {!effectiveProjectId ? <ListEmpty>Select a project first.</ListEmpty> : <div className="grid gap-5 lg:grid-cols-5">
              <Card className="lg:col-span-3"><CardHeader><CardTitle>Registered sources</CardTitle><CardDescription>Register provenance and contracts. Source payloads are intentionally never uploaded through this API. Source contract edits are not supported: register a new versioned source when its contract changes.</CardDescription></CardHeader><CardContent className="space-y-3">
                {detailLoading ? <Loader2 className="h-5 w-5 animate-spin" /> : (detail?.sources ?? []).length === 0 ? <ListEmpty>No sources registered for this project.</ListEmpty> : (detail?.sources ?? []).map((source) => <div key={source.id} className="rounded-md border p-3"><div className="flex justify-between gap-3"><div><p className="font-medium">{source.name || source.title || "Untitled source"}</p><p className="text-xs text-muted-foreground">{source.sourceType || source.source_type || "source"} · {source.metadata?.provenance || "provenance not recorded"}</p></div><Badge variant="outline">{source.contractStatus || source.contract_status || source.status || "registered"}</Badge></div><p className="mt-2 text-xs text-muted-foreground">Joinability: {source.identityJoinability || source.identity_joinability || "unresolved"} · Version: {source.metadata?.version || "not recorded"} · checksum: {source.metadata?.checksum || "not recorded"}</p></div>)}
              </CardContent></Card>
              <Card className="lg:col-span-2"><CardHeader><CardTitle>Register source</CardTitle><CardDescription>Metadata only. This cannot grant adapter permissions.</CardDescription></CardHeader><CardContent className="space-y-3">
                <div><Label>Name</Label><Input value={sourceForm.name} onChange={(e) => setSourceForm({ ...sourceForm, name: e.target.value })} placeholder="Melissa architecture inventory" /></div>
                <div><Label>Type</Label><Select value={sourceForm.sourceType} onValueChange={(value) => setSourceForm({ ...sourceForm, sourceType: value })}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="document">Document</SelectItem><SelectItem value="adapter-contract">Adapter contract</SelectItem><SelectItem value="dataset-inventory">Dataset inventory</SelectItem></SelectContent></Select></div>
                <div className="grid grid-cols-2 gap-3"><div><Label>Contract status</Label><Select value={sourceForm.contractStatus} onValueChange={(value) => setSourceForm({ ...sourceForm, contractStatus: value })}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="existing">Existing</SelectItem><SelectItem value="disconnected">Disconnected</SelectItem><SelectItem value="proposed">Proposed</SelectItem><SelectItem value="vendor_unverified">Vendor-unverified</SelectItem><SelectItem value="blocked">Blocked</SelectItem></SelectContent></Select></div><div><Label>Identity joinability</Label><Select value={sourceForm.identityJoinability} onValueChange={(value) => setSourceForm({ ...sourceForm, identityJoinability: value })}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="verified">Verified</SelectItem><SelectItem value="proposed">Proposed</SelectItem><SelectItem value="unresolved">Unresolved</SelectItem><SelectItem value="blocked">Blocked</SelectItem></SelectContent></Select></div></div>
                <div><Label>Provenance</Label><Input value={sourceForm.provenance} onChange={(e) => setSourceForm({ ...sourceForm, provenance: e.target.value })} placeholder="Owner-controlled source register" /></div>
                <div className="grid grid-cols-2 gap-3"><div><Label>Version</Label><Input value={sourceForm.version} onChange={(e) => setSourceForm({ ...sourceForm, version: e.target.value })} /></div><div><Label>Checksum</Label><Input value={sourceForm.checksum} onChange={(e) => setSourceForm({ ...sourceForm, checksum: e.target.value })} /></div></div>
                <Button onClick={() => addSource.mutate()} disabled={!sourceForm.name.trim() || !sourceForm.provenance.trim() || addSource.isPending} className="w-full"><Plus className="mr-1.5 h-4 w-4" />{addSource.isPending ? "Registering…" : "Register source"}</Button>
              </CardContent></Card>
            </div>}
          </TabsContent>

          <TabsContent value="cohorts" className="space-y-5">
            {projectPicker}
            {!effectiveProjectId ? <ListEmpty>Select a project first.</ListEmpty> : <div className="grid gap-5 lg:grid-cols-5">
              <Card className="lg:col-span-3"><CardHeader><CardTitle>Cohort definitions</CardTitle><CardDescription>Preview only evaluates rules; it does not migrate, provision, or create membership. Cohort definitions are immutable once frozen; create a successor cohort to revise rules.</CardDescription></CardHeader><CardContent className="space-y-3">
                <div className="rounded-md border bg-muted/30 p-3"><Label>Completed ingestion watermark for preview and freeze</Label><Select value={freezeForm.sourceWatermark} onValueChange={(value) => setFreezeForm((current) => ({ ...current, sourceWatermark: value }))}><SelectTrigger className="mt-1"><SelectValue placeholder="Choose a completed ingestion checkpoint" /></SelectTrigger><SelectContent>{completedIngestions.map((job) => <SelectItem key={job.id} value={job.id}>{job.id} · {job.acceptedCount} accepted · completed {formatDate(job.updatedAt)}</SelectItem>)}{completedIngestionJobId && !completedIngestions.some((job) => job.id === completedIngestionJobId) && <SelectItem value={completedIngestionJobId}>{completedIngestionJobId} · current completed checkpoint</SelectItem>}</SelectContent></Select><p className="mt-2 text-xs text-muted-foreground">A preview is always scoped to one durable, reconciled completed ingestion. Freeze requires the same selected watermark that was used for its preview.</p></div>
                {cohorts.length === 0 ? <ListEmpty><strong className="block text-foreground">No configured cohorts</strong><span className="mt-1 block">Define accountId, userId, lineId, brandId, and source-key exclusion rules before any membership can be considered.</span></ListEmpty> : cohorts.map((cohort) => <div key={cohort.id} className="rounded-md border p-3"><div className="flex flex-wrap items-start justify-between gap-3"><div><p className="font-medium">{cohort.name}</p><p className="text-xs text-muted-foreground">Required attributes: {cohort.rules?.requiredAttributes?.join(", ") || "none"} · grouping: {cohort.groupingPolicy?.multiLineBoundary || cohort.grouping_policy?.multiLineBoundary || "unknown"}</p></div><Badge variant={statusVariant(cohort.status)}>{cohort.status || "draft"}</Badge></div><div className="mt-3 flex flex-wrap gap-2"><Button size="sm" variant="outline" onClick={() => { setPreviewCohortId(cohort.id); setPreviewSourceWatermark(freezeForm.sourceWatermark); }} disabled={!selectedWatermarkIsAvailable}><FileSearch className="mr-1 h-3.5 w-3.5" />Preview</Button>{snapshotsByCohort.get(cohort.id) ? <Link href={`/admin/boss-diagnostics?${new URLSearchParams({ mode: "cohort", projectId: effectiveProjectId, cohortId: cohort.id, snapshotId: snapshotsByCohort.get(cohort.id)!.id }).toString()}`}><Button size="sm" variant="outline" data-testid={`link-cohort-diagnostics-${cohort.id}`}>View diagnostics</Button></Link> : <span className="self-center text-xs text-muted-foreground" data-testid={`text-cohort-diagnostics-unavailable-${cohort.id}`}>Diagnostics available after an immutable snapshot is frozen.</span>}{cohort.status !== "frozen" && <Button size="sm" variant="outline" onClick={() => setFreezeCohortId(cohort.id)} disabled={freezeCohort.isPending}><LockKeyhole className="mr-1 h-3.5 w-3.5" />Freeze snapshot</Button>}</div>{snapshotsByCohort.get(cohort.id) && <p className="mt-2 text-xs text-muted-foreground">Saved snapshot: {snapshotsByCohort.get(cohort.id)!.id} · v{snapshotsByCohort.get(cohort.id)!.version} · {snapshotsByCohort.get(cohort.id)!.memberCount} members{snapshotsByCohort.get(cohort.id)!.sourceWatermark && <> · watermark {snapshotsByCohort.get(cohort.id)!.sourceWatermark}</>}</p>}</div>)}
                {previewCohortId && <div className="rounded-md border bg-muted/30 p-4" data-testid="migration-cohort-preview"><div className="mb-3 flex items-center justify-between"><p className="font-medium">Deterministic membership preview</p>{previewLoading && <Loader2 className="h-4 w-4 animate-spin" />}</div>{preview && <><div className="grid grid-cols-3 gap-3 text-center"><div className="rounded bg-background p-3"><p className="text-xl font-semibold text-emerald-600">{preview.eligible ?? 0}</p><p className="text-xs text-muted-foreground">Eligible</p></div><div className="rounded bg-background p-3"><p className="text-xl font-semibold text-amber-600">{preview.blocked ?? 0}</p><p className="text-xs text-muted-foreground">Blocked</p></div><div className="rounded bg-background p-3"><p className="text-xl font-semibold text-destructive">{preview.unknown ?? 0}</p><p className="text-xs text-muted-foreground">Unknown</p></div></div><p className="mt-3 text-xs text-muted-foreground">Freshness: {typeof preview.freshness === "string" ? preview.freshness : preview.freshness?.status || preview.freshness?.observedAt || "unknown"}</p>{exclusionRows.length > 0 && <div className="mt-2 text-xs text-muted-foreground">Exclusions: {exclusionRows.map(([reason, count]) => `${reason} (${count})`).join(" · ")}</div>}</>}</div>}
              </CardContent></Card>
              <Card className="lg:col-span-2"><CardHeader><CardTitle>Define cohort</CardTitle><CardDescription>Unknown and stale attributes remain unknown; filters intersect with the base eligibility contract.</CardDescription></CardHeader><CardContent className="space-y-3">
                <div><Label>Name</Label><Input value={cohortForm.name} onChange={(e) => setCohortForm({ ...cohortForm, name: e.target.value })} placeholder="Renewal-aligned study" /></div>
                <div><Label>Additional required attribute names</Label><Input value={cohortForm.requiredAttributes} onChange={(e) => setCohortForm({ ...cohortForm, requiredAttributes: e.target.value })} placeholder="accountId, geography" /><p className="mt-1 text-xs text-muted-foreground">Comma-separated attributes keys. Every cohort also requires accountStatus, expiryAt, and a valid observedAt; whole-account grouping also requires accountId.</p></div>
                <div><Label>Maximum data age (seconds)</Label><Input type="number" min="1" value={cohortForm.maxAgeSeconds} onChange={(e) => setCohortForm({ ...cohortForm, maxAgeSeconds: e.target.value })} /></div>
                <div><Label>Source-key exclusions</Label><Input value={cohortForm.exclusions} onChange={(e) => setCohortForm({ ...cohortForm, exclusions: e.target.value })} placeholder="synthetic-record-to-exclude, another-source-key" /><p className="mt-1 text-xs text-muted-foreground">Comma-separated sourceKey values. These records are blocked, even if their attributes otherwise match.</p></div>
                <div><Label>Typed attribute filters (JSON array)</Label><Textarea value={cohortForm.filtersJson} onChange={(e) => setCohortForm({ ...cohortForm, filtersJson: e.target.value })} rows={7} /><p className="mt-1 text-xs text-muted-foreground">Each filter has attribute, type, operator, and value; all filters must match. Allowed attributes: geography, brandId, productId, accountId, userId, lineId, expiryAt, osVersion. Types: string, number, boolean, date. Operators: equals, not_equals, in, not_in, greater_than, greater_than_or_equal, less_than, less_than_or_equal, exists. Ordered comparisons require number/date; in/not_in use an array; exists has no value. An osVersion condition also requires provenance.deviceVerified to be true. Example: <code>{typedFilterExample}</code>.</p></div>
                <div className="rounded-md border border-amber-300 bg-amber-50/50 p-3 text-xs text-amber-950 dark:bg-amber-950/15 dark:text-amber-100"><p className="font-medium">Exact unknown reasons</p><p className="mt-1">Observation time is unknown (missing or invalid observedAt); Required attributes are stale (older than the configured maximum); a configured attribute is unknown (empty); Account status is unknown; Expiry/validity is unknown; or Expiry/validity is invalid. Missing or invalid filter attributes also remain unknown rather than matching.</p></div>
                <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={cohortForm.wholeAccountRequired} onChange={(e) => setCohortForm({ ...cohortForm, wholeAccountRequired: e.target.checked })} />Whole-account grouping required</label>
                <div><Label>Multi-line boundary</Label><Select value={cohortForm.multiLineBoundary} onValueChange={(value) => setCohortForm({ ...cohortForm, multiLineBoundary: value })}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="unknown">Unknown</SelectItem><SelectItem value="account">Account</SelectItem><SelectItem value="line">Line</SelectItem></SelectContent></Select></div>
                <Button className="w-full" onClick={() => createCohort.mutate()} disabled={!cohortForm.name.trim() || createCohort.isPending}><Users className="mr-1.5 h-4 w-4" />{createCohort.isPending ? "Creating…" : "Create cohort definition"}</Button>
              </CardContent></Card>
            </div>}
            {effectiveProjectId && <MigrationReasoning projectId={effectiveProjectId} className="pt-5" />}
            {effectiveProjectId && <MigrationStudies projectId={effectiveProjectId} className="pt-5" />}
          </TabsContent>

          <TabsContent value="rehearsals" className="space-y-5">
            {projectPicker}
            <Card><CardHeader><CardTitle>Eligible synthetic fixture</CardTitle><CardDescription>Copy or download this isolated JSON example to create a file for deliberate upload. It is never registered, imported, or otherwise used automatically.</CardDescription></CardHeader><CardContent className="space-y-3"><div className="flex flex-wrap gap-2"><Button size="sm" variant="outline" onClick={() => void copySyntheticFixture()}>Copy JSON</Button><Button size="sm" variant="outline" onClick={downloadSyntheticFixture}>Download JSON</Button></div><p className="text-xs text-muted-foreground">The copied/downloaded version generates a current ISO <code>observedAt</code>. It includes all baseline eligibility attributes and is isolated synthetic data.</p><pre className="max-h-64 overflow-auto rounded bg-muted p-3 text-xs">{syntheticFixtureText}</pre><div className="text-xs text-muted-foreground"><p><code>attributes.accountStatus</code> must be non-empty (active is eligible; suspended, terminated, and fraud_hold are blocked).</p><p><code>attributes.expiryAt</code> must be a valid future ISO timestamp and <code>observedAt</code> must be a valid ISO timestamp. Include every cohort-required attribute; include <code>accountId</code> for whole-account cohorts. <code>canonicalAccountId</code> is included for cohorts that require it.</p></div></CardContent></Card>
            <div className="grid gap-5 lg:grid-cols-2"><Card><CardHeader><CardTitle>Synthetic rehearsal</CardTitle><CardDescription>Use bounded synthetic data to exercise mapping and recovery. It never creates production identities, network services, or provider calls.</CardDescription></CardHeader><CardContent className="space-y-3"><div><Label>Rehearsal label</Label><Input value={rehearsalForm.label} onChange={(e) => setRehearsalForm({ ...rehearsalForm, label: e.target.value })} placeholder="Chunk recovery rehearsal (local label)" /></div><div><Label>Synthetic records (1–10,000,000)</Label><Input type="number" min="1" max="10000000" value={rehearsalForm.chunkSize} onChange={(e) => setRehearsalForm({ ...rehearsalForm, chunkSize: e.target.value })} /></div><Button onClick={() => createRehearsal.mutate()} disabled={!effectiveProjectId || !rehearsalForm.label.trim() || createRehearsal.isPending}><Beaker className="mr-1.5 h-4 w-4" />{createRehearsal.isPending ? "Queueing…" : "Queue synthetic rehearsal"}</Button></CardContent></Card>
              <Card><CardHeader><CardTitle>Bounded synthetic chunk upload</CardTitle><CardDescription>Register a resumable job, then upload an explicitly synthetic JSON array of up to 10,000 rows. Operational source payloads remain unavailable.</CardDescription></CardHeader><CardContent className="space-y-3"><div><Label>Source checksum</Label><Input value={ingestionForm.sourceChecksum} onChange={(e) => setIngestionForm({ ...ingestionForm, sourceChecksum: e.target.value })} placeholder="64-character SHA-256 checksum" /></div><div><Label>Schema mapping (JSON)</Label><Textarea value={ingestionForm.schemaMapping} onChange={(e) => setIngestionForm({ ...ingestionForm, schemaMapping: e.target.value })} rows={3} /></div><div><Label>Chunk size</Label><Input type="number" min="1" max="10000" value={ingestionForm.chunkSize} onChange={(e) => setIngestionForm({ ...ingestionForm, chunkSize: e.target.value })} /></div><Button variant="outline" onClick={() => registerIngestion.mutate()} disabled={!effectiveProjectId || !/^[a-f0-9]{64}$/i.test(ingestionForm.sourceChecksum.trim()) || registerIngestion.isPending}><Upload className="mr-1.5 h-4 w-4" />{registerIngestion.isPending ? "Registering…" : "Register synthetic ingestion job"}</Button>{ingestionJobId && <div className="rounded-md border border-dashed p-3"><p className="mb-2 text-sm font-medium">Job ready: {ingestionJobId}</p><p className="mb-3 text-xs text-muted-foreground">The selected file is parsed locally, then its canonical JSON representation is SHA-256 checked client-side and sent as an explicitly synthetic, durable chunk. No carrier identity, login, or service can be created.</p><input ref={syntheticChunkInput} type="file" accept=".json,application/json" className="sr-only" onChange={(event) => { const file = event.target.files?.[0]; if (file) uploadSyntheticChunk.mutate(file); event.target.value = ""; }} /><Button size="sm" onClick={() => syntheticChunkInput.current?.click()} disabled={uploadSyntheticChunk.isPending}>{uploadSyntheticChunk.isPending ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <Upload className="mr-1.5 h-4 w-4" />}{uploadSyntheticChunk.isPending ? "Uploading…" : "Upload synthetic JSON chunk"}</Button>{completedIngestionJobId === ingestionJobId && <p className="mt-2 text-xs font-medium text-emerald-700 dark:text-emerald-300">Completed ingestion checkpoint available for cohort freeze.</p>}</div>}</CardContent></Card>
            </div>
          </TabsContent>

          <TabsContent value="runs" className="space-y-5">
            {projectPicker}
            <Card><CardHeader><CardTitle>Dry-run waves and execution state</CardTitle><CardDescription>Execution state is not provider confirmation. Live scheduling is unavailable until applicable adapter certification and fresh evidence exist.</CardDescription></CardHeader><CardContent className="space-y-4">
              <div className="grid gap-3 rounded-md border p-4 md:grid-cols-2"><div><Label>Wave label</Label><Input value={waveForm.name} onChange={(e) => setWaveForm({ ...waveForm, name: e.target.value })} placeholder="Snapshot rehearsal wave" /></div><div><Label>Frozen snapshot</Label><Select value={waveForm.snapshotId} onValueChange={(value) => setWaveForm({ ...waveForm, snapshotId: value })}><SelectTrigger><SelectValue placeholder="Select a saved cohort snapshot" /></SelectTrigger><SelectContent>{availableSnapshots.map((snapshot) => <SelectItem key={snapshot.id} value={snapshot.id}>{cohorts.find((cohort) => cohort.id === snapshot.cohortId)?.name || snapshot.cohortId} · v{snapshot.version} · {snapshot.memberCount} members · {snapshot.id}</SelectItem>)}</SelectContent></Select></div><div><Label>Approval ID (optional)</Label><Select value={waveForm.approvalId} onValueChange={(value) => setWaveForm({ ...waveForm, approvalId: value })}><SelectTrigger><SelectValue placeholder="Select a saved Owner approval" /></SelectTrigger><SelectContent>{availableApprovals.map((approval) => <SelectItem key={approval.id} value={approval.id}>{approval.decision || "Recorded"} · {approval.policyVersion || approval.policy_version || "policy not recorded"} · {approval.id}</SelectItem>)}</SelectContent></Select></div><div className="flex items-end"><Button onClick={() => createWave.mutate()} disabled={!effectiveProjectId || !waveForm.name.trim() || !waveForm.snapshotId || createWave.isPending}><Plus className="mr-1 h-4 w-4" />Create dry-run</Button></div></div>
              {runsLoading ? <Loader2 className="h-5 w-5 animate-spin" /> : (runsData?.waves ?? waves).length === 0 ? <ListEmpty>No waves exist. A frozen cohort snapshot is required before a dry-run wave can be created.</ListEmpty> : (runsData?.waves ?? waves).map((wave) => <div key={wave.id} className="rounded-md border p-4"><div className="flex flex-wrap items-start justify-between gap-3"><div><p className="font-medium">{wave.name || `Wave ${wave.id.slice(0, 8)}`}</p><p className="text-xs text-muted-foreground">Mode: {wave.mode || "dry_run"} · created {formatDate(wave.createdAt)}</p></div><Badge variant={statusVariant(wave.state || wave.status)}>{wave.state || wave.status || "draft"}</Badge></div>{wave.stageCounts && <p className="mt-2 text-xs text-muted-foreground">Stages: {Object.entries(wave.stageCounts).map(([stage, count]) => `${stage} ${count}`).join(" · ")}</p>}<div className="mt-3 flex flex-wrap gap-2"><Button size="sm" variant="outline" onClick={() => controlWave.mutate({ waveId: wave.id, action: "schedule" })} disabled={controlWave.isPending}><Play className="mr-1 h-3.5 w-3.5" />Schedule dry-run</Button><Button size="sm" variant="outline" onClick={() => controlWave.mutate({ waveId: wave.id, action: "pause" })} disabled={controlWave.isPending}><Pause className="mr-1 h-3.5 w-3.5" />Pause</Button><Button size="sm" variant="outline" onClick={() => controlWave.mutate({ waveId: wave.id, action: "resume" })} disabled={controlWave.isPending}><RefreshCw className="mr-1 h-3.5 w-3.5" />Resume</Button><Button size="sm" variant="destructive" onClick={() => controlWave.mutate({ waveId: wave.id, action: "stop" })} disabled={controlWave.isPending}><CircleStop className="mr-1 h-3.5 w-3.5" />Stop</Button></div></div>)}
            </CardContent></Card>
            {effectiveProjectId && <MigrationMembers projectId={effectiveProjectId} />}
          </TabsContent>

          <TabsContent value="exceptions" className="space-y-5">
            {projectPicker}
            <Card><CardHeader><CardTitle>Exceptions and reconciliation</CardTitle><CardDescription>Unknown outcomes stay blocked for reconciliation; they are never blindly retried.</CardDescription></CardHeader><CardContent>{(runsData?.exceptions ?? detail?.exceptions ?? []).length === 0 ? <ListEmpty>No exceptions are currently recorded. This does not certify a wave or provider outcome.</ListEmpty> : <div className="space-y-3">{(runsData?.exceptions ?? detail?.exceptions ?? []).map((exception) => <div key={exception.id} className="rounded-md border p-3"><div className="flex flex-wrap items-start justify-between gap-3"><div><p className="font-medium">{exception.code || "Migration exception"}</p><p className="text-sm text-muted-foreground">{exception.message || "No safe automatic resolution is recorded."}</p></div><Badge variant={statusVariant(exception.status)}>{exception.status || "open"}</Badge></div><p className="mt-2 text-xs text-muted-foreground">Stage: {exception.stage || "not recorded"} · {formatDate(exception.createdAt)}</p></div>)}</div>}</CardContent></Card>
          </TabsContent>

          <TabsContent value="evidence" className="space-y-5">
            {projectPicker}
            <Card><CardHeader><CardTitle>Approved observability producer evidence</CardTitle><CardDescription>Owner-only, read-only evaluation against a saved immutable cohort snapshot. The producer verifies project brand/environment and the exact cohort reference; this result cannot approve, resume, or write migration work.</CardDescription></CardHeader><CardContent className="space-y-3"><div className="grid gap-3 md:grid-cols-2"><div><Label>Saved cohort snapshot</Label><Select value={observabilityEvidenceForm.snapshotId} onValueChange={(snapshotId) => setObservabilityEvidenceForm((current) => ({ ...current, snapshotId }))}><SelectTrigger><SelectValue placeholder="Select a saved cohort snapshot" /></SelectTrigger><SelectContent>{availableSnapshots.map((snapshot) => <SelectItem key={snapshot.id} value={snapshot.id}>{cohorts.find((cohort) => cohort.id === snapshot.cohortId)?.name || snapshot.cohortId} · v{snapshot.version} · {snapshot.id}</SelectItem>)}</SelectContent></Select></div><div><Label>Approved observability evidence ID</Label><Input value={observabilityEvidenceForm.observabilityEvidenceId} onChange={(event) => setObservabilityEvidenceForm((current) => ({ ...current, observabilityEvidenceId: event.target.value }))} placeholder="UUID from approved observability evidence" /></div><div><Label>Policy version</Label><Input value={observabilityEvidenceForm.policyVersion} onChange={(event) => setObservabilityEvidenceForm((current) => ({ ...current, policyVersion: event.target.value }))} placeholder="readiness-v1" /></div><div><Label>Required metric</Label><Input value={observabilityEvidenceForm.metricId} onChange={(event) => setObservabilityEvidenceForm((current) => ({ ...current, metricId: event.target.value }))} placeholder="service-verification" /></div><div><Label>Maximum metric age (seconds)</Label><Input type="number" min="1" max="604800" value={observabilityEvidenceForm.maxAgeSeconds} onChange={(event) => setObservabilityEvidenceForm((current) => ({ ...current, maxAgeSeconds: event.target.value }))} /></div><div><Label>Approved scope reference</Label><Input value={observabilityEvidenceForm.scopeReference} onChange={(event) => setObservabilityEvidenceForm((current) => ({ ...current, scopeReference: event.target.value }))} placeholder="Exact approved producer scope" /></div></div><Button onClick={() => evaluateObservabilityEvidence.mutate()} disabled={!effectiveProjectId || !observabilityEvidenceForm.snapshotId || !observabilityEvidenceForm.observabilityEvidenceId.trim() || !observabilityEvidenceForm.policyVersion.trim() || !observabilityEvidenceForm.metricId.trim() || !observabilityEvidenceForm.scopeReference.trim() || !Number.isInteger(Number(observabilityEvidenceForm.maxAgeSeconds)) || Number(observabilityEvidenceForm.maxAgeSeconds) < 1 || Number(observabilityEvidenceForm.maxAgeSeconds) > 604800 || evaluateObservabilityEvidence.isPending}><ShieldCheck className="mr-1.5 h-4 w-4" />{evaluateObservabilityEvidence.isPending ? "Evaluating producer evidence…" : "Evaluate approved producer evidence"}</Button>{evaluateObservabilityEvidence.data && <div className="rounded-md border bg-muted/30 p-3 text-sm"><div className="flex flex-wrap items-center justify-between gap-2"><p className="font-medium">Producer result · {evaluateObservabilityEvidence.data.provider} {evaluateObservabilityEvidence.data.evidence.version}</p><Badge variant={statusVariant(evaluateObservabilityEvidence.data.gate.outcome)}>{evaluateObservabilityEvidence.data.gate.outcome}</Badge></div><p className="mt-2 text-xs text-muted-foreground">Scope: {evaluateObservabilityEvidence.data.evidence.scopeReference} · observed {formatDate(evaluateObservabilityEvidence.data.evidence.observedAt)} · authority: {evaluateObservabilityEvidence.data.authority} · live writes: {evaluateObservabilityEvidence.data.liveWritesEnabled ? "enabled" : "disabled"}</p>{evaluateObservabilityEvidence.data.gate.reasons.length > 0 && <p className="mt-2 text-xs text-muted-foreground">Gate reasons: {evaluateObservabilityEvidence.data.gate.reasons.join(" · ")}</p>}<div className="mt-3 space-y-2">{evaluateObservabilityEvidence.data.evidence.metrics.map((metric) => <div key={metric.metricId} className="rounded border bg-background p-2 text-xs"><div className="flex flex-wrap items-center justify-between gap-2"><span className="font-medium">{metric.metricId}</span><Badge variant={statusVariant(metric.availability)}>{metric.availability}</Badge></div><p className="mt-1 text-muted-foreground">Freshness: {metric.freshnessSeconds === null ? "unknown" : `${metric.freshnessSeconds}s`} · completeness: {metric.completeness} · measured {formatDate(metric.measuredAt)} · provenance: {metric.provenance}</p></div>)}</div></div>}</CardContent></Card>
            <div className="grid gap-5 lg:grid-cols-5"><Card className="lg:col-span-3"><CardHeader><CardTitle>Evidence gate evaluation</CardTitle><CardDescription>Structured evidence is evaluated in an observation-only migration-control context. An unavailable, missing, stale, or incomplete required metric produces an unknown gate and blocks live stages.</CardDescription></CardHeader><CardContent className="space-y-3"><div className="grid gap-3 md:grid-cols-2"><div><Label>Policy version</Label><Input value={evidenceForm.policyVersion} onChange={(e) => setEvidenceForm({ ...evidenceForm, policyVersion: e.target.value })} placeholder="readiness-v1" /></div><div><Label>Metric ID</Label><Input value={evidenceForm.metricId} onChange={(e) => setEvidenceForm({ ...evidenceForm, metricId: e.target.value })} placeholder="service-verification" /></div></div><div className="grid gap-3 md:grid-cols-3"><div><Label>Maximum age (seconds)</Label><Input type="number" min="1" value={evidenceForm.maxAgeSeconds} onChange={(e) => setEvidenceForm({ ...evidenceForm, maxAgeSeconds: e.target.value })} /></div><div><Label>Value</Label><Input type="number" value={evidenceForm.value} onChange={(e) => setEvidenceForm({ ...evidenceForm, value: e.target.value })} /></div><div><Label>Unit</Label><Input value={evidenceForm.unit} onChange={(e) => setEvidenceForm({ ...evidenceForm, unit: e.target.value })} placeholder="percent" /></div></div><div className="grid grid-cols-2 gap-3"><div><Label>Completeness</Label><Select value={evidenceForm.completeness} onValueChange={(value) => setEvidenceForm({ ...evidenceForm, completeness: value })}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="complete">Complete</SelectItem><SelectItem value="partial">Partial</SelectItem><SelectItem value="unknown">Unknown</SelectItem></SelectContent></Select></div><div><Label>Availability</Label><Select value={evidenceForm.availability} onValueChange={(value) => setEvidenceForm({ ...evidenceForm, availability: value })}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="available">Available</SelectItem><SelectItem value="unavailable">Unavailable</SelectItem><SelectItem value="unknown">Unknown</SelectItem></SelectContent></Select></div></div>{evidenceForm.availability === "available" && <div className="grid grid-cols-3 gap-3"><div><Label>Provider</Label><Input value={evidenceForm.provider} onChange={(e) => setEvidenceForm({ ...evidenceForm, provider: e.target.value })} /></div><div><Label>Provider version</Label><Input value={evidenceForm.version} onChange={(e) => setEvidenceForm({ ...evidenceForm, version: e.target.value })} /></div><div><Label>Scope reference</Label><Input value={evidenceForm.scopeReference} onChange={(e) => setEvidenceForm({ ...evidenceForm, scopeReference: e.target.value })} /></div></div>}<Button onClick={() => evaluateEvidence.mutate()} disabled={!effectiveProjectId || !evidenceForm.policyVersion.trim() || !evidenceForm.metricId.trim() || evaluateEvidence.isPending}><ShieldCheck className="mr-1.5 h-4 w-4" />{evaluateEvidence.isPending ? "Evaluating…" : "Evaluate evidence gate"}</Button></CardContent></Card>
              <Card className="lg:col-span-2"><CardHeader><CardTitle>Provider availability</CardTitle><CardDescription>Availability and constraints are reported dynamically. Observability is limited to Owner-bound snapshot reads; live adapter certification remains unavailable.</CardDescription></CardHeader><CardContent className="space-y-2">{!providersData ? <Loader2 className="h-5 w-5 animate-spin" /> : [...providersData.evidence, ...providersData.adapters].map((provider) => <div key={`${provider.name}-${provider.version || "unknown"}`} className="rounded-md border p-3"><div className="flex justify-between gap-2"><p className="font-medium">{provider.name || "Unnamed provider"}</p><Badge variant={statusVariant(provider.availability || provider.status)}>{provider.availability || provider.status || "unknown"}</Badge></div><p className="mt-1 text-xs text-muted-foreground">Interface {provider.version || "not recorded"}</p></div>)}</CardContent></Card></div>
            <Card><CardHeader><CardTitle>Owner approval</CardTitle><CardDescription>Approvals are immutable decisions tied to a frozen snapshot, policy, and evidence. Operational evidence providers are unavailable; only an explicitly synthetic dry-run fixture can pass this release’s dry-run gate.</CardDescription></CardHeader><CardContent className="grid gap-3 md:grid-cols-2"><div><Label>Frozen snapshot ID (optional)</Label><Input value={approvalForm.snapshotId} onChange={(e) => setApprovalForm({ ...approvalForm, snapshotId: e.target.value })} placeholder="UUID from freeze result" /></div><div><Label>Decision</Label><Select value={approvalForm.decision} onValueChange={(value) => setApprovalForm({ ...approvalForm, decision: value })}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="approved">Approve</SelectItem><SelectItem value="rejected">Reject</SelectItem></SelectContent></Select></div><div><Label>Policy version</Label><Input value={approvalForm.policyVersion} onChange={(e) => setApprovalForm({ ...approvalForm, policyVersion: e.target.value })} placeholder="readiness-v1" /></div><div><Label>Required metric ID</Label><Input value={approvalForm.requiredMetricId} onChange={(e) => setApprovalForm({ ...approvalForm, requiredMetricId: e.target.value })} placeholder="service-verification" /></div><div><Label>Maximum metric age (seconds)</Label><Input type="number" min="1" value={approvalForm.maxAgeSeconds} onChange={(e) => setApprovalForm({ ...approvalForm, maxAgeSeconds: e.target.value })} /></div><div><Label>Decision expiry</Label><Input type="datetime-local" value={approvalForm.expiresAt} onChange={(e) => setApprovalForm({ ...approvalForm, expiresAt: e.target.value })} /></div><div><Label>Evidence mode</Label><Select value={approvalForm.evidenceAvailable} onValueChange={(value) => setApprovalForm({ ...approvalForm, evidenceAvailable: value })}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="unavailable">Unavailable (fails closed)</SelectItem><SelectItem value="synthetic">Explicit synthetic dry-run fixture</SelectItem></SelectContent></Select></div><div><Label>Owner rationale</Label><Input value={approvalForm.rationale} onChange={(e) => setApprovalForm({ ...approvalForm, rationale: e.target.value })} placeholder="Reason for this decision" /></div><div className="md:col-span-2"><Button onClick={() => addApproval.mutate()} disabled={!effectiveProjectId || !approvalForm.policyVersion.trim() || !approvalForm.requiredMetricId.trim() || !approvalForm.expiresAt || approvalForm.rationale.trim().length < 3 || addApproval.isPending}><CheckCircle2 className="mr-1.5 h-4 w-4" />{addApproval.isPending ? "Recording…" : "Record Owner decision"}</Button></div></CardContent></Card>
          </TabsContent>
        </Tabs>
      </main>

      <Dialog open={!!freezeCohortId} onOpenChange={(open) => !open && setFreezeCohortId(null)}>
        <DialogContent className="max-w-lg" data-testid="dialog-freeze-migration-cohort">
          <DialogHeader>
            <DialogTitle>Freeze immutable cohort snapshot</DialogTitle>
            <DialogDescription>
              This requires an explicit eligible population, a source watermark, and Owner approval of the grouping rule. Unknown or stale records remain excluded.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div><Label>Policy version</Label><Input value={freezeForm.policyVersion} onChange={(e) => setFreezeForm({ ...freezeForm, policyVersion: e.target.value })} placeholder="eligibility-v1" /></div>
            <div><Label>Catalog version (optional)</Label><Input value={freezeForm.catalogVersion} onChange={(e) => setFreezeForm({ ...freezeForm, catalogVersion: e.target.value })} /></div>
            <div><Label>Migration path</Label><Select value={freezeForm.migrationPath} onValueChange={(value) => setFreezeForm({ ...freezeForm, migrationPath: value })}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="batch">Batch</SelectItem><SelectItem value="renewal_aligned">Renewal-aligned</SelectItem><SelectItem value="event_triggered">Event-triggered</SelectItem></SelectContent></Select></div>
            <div><Label>Previewed ingestion checkpoint</Label><Input value={freezeForm.sourceWatermark} readOnly placeholder="Choose a completed ingestion and run Preview first" /><p className="mt-1 text-xs text-muted-foreground">Freeze uses the unchanged watermark from this cohort’s completed preview. To use another saved checkpoint, choose it in Cohorts and run Preview again.</p></div>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={freezeForm.groupingApproved} onChange={(e) => setFreezeForm({ ...freezeForm, groupingApproved: e.target.checked })} />I approve the account and multi-line grouping policy for this snapshot.</label>
          </div>
          <DialogFooter><Button variant="outline" onClick={() => setFreezeCohortId(null)} disabled={freezeCohort.isPending}>Cancel</Button><Button onClick={() => freezeCohort.mutate()} disabled={!freezeForm.policyVersion.trim() || !selectedWatermarkIsAvailable || !previewUsesSelectedWatermark || !freezeForm.groupingApproved || freezeCohort.isPending}>{freezeCohort.isPending && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}Freeze snapshot</Button></DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={editProjectOpen} onOpenChange={setEditProjectOpen}>
        <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto" data-testid="dialog-edit-migration-project">
          <DialogHeader><DialogTitle>Edit project planning details</DialogTitle><DialogDescription>Changes retain the project’s seed identity and never enable live migration writes.</DialogDescription></DialogHeader>
          <div className="space-y-4"><div><Label>Name</Label><Input value={editProjectForm.name} onChange={(e) => setEditProjectForm({ ...editProjectForm, name: e.target.value })} /></div><div className="grid gap-4 md:grid-cols-2"><div><Label>Source contract</Label><Input value={editProjectForm.sourceContract} onChange={(e) => setEditProjectForm({ ...editProjectForm, sourceContract: e.target.value })} /></div><div><Label>Target contract</Label><Input value={editProjectForm.targetContract} onChange={(e) => setEditProjectForm({ ...editProjectForm, targetContract: e.target.value })} /></div></div><div className="grid gap-4 md:grid-cols-3"><div><Label>Brand ID</Label><Input value={editProjectForm.brandId} onChange={(e) => setEditProjectForm({ ...editProjectForm, brandId: e.target.value })} /></div><div><Label>Environment</Label><Select value={editProjectForm.environment} onValueChange={(value) => setEditProjectForm({ ...editProjectForm, environment: value })}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="staging">Staging</SelectItem><SelectItem value="production">Production metadata only</SelectItem></SelectContent></Select></div><div><Label>Status</Label><Select value={editProjectForm.status} onValueChange={(value) => setEditProjectForm({ ...editProjectForm, status: value })}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="draft">Draft</SelectItem><SelectItem value="paused">Paused</SelectItem><SelectItem value="archived">Archived</SelectItem></SelectContent></Select></div></div><div><Label>Membership policy</Label><Textarea value={editProjectForm.membershipPolicy} onChange={(e) => setEditProjectForm({ ...editProjectForm, membershipPolicy: e.target.value })} rows={4} placeholder="Planning-only eligibility and grouping policy" /></div></div>
          <DialogFooter><Button variant="outline" onClick={() => setEditProjectOpen(false)}>Cancel</Button><Button onClick={() => updateProject.mutate()} disabled={!editProjectForm.name.trim() || !editProjectForm.sourceContract.trim() || !editProjectForm.targetContract.trim() || updateProject.isPending}>{updateProject.isPending && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}Save planning details</Button></DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!reviewDocumentId} onOpenChange={(open) => !open && setReviewDocumentId(null)}>
        <DialogContent className="max-w-lg" data-testid="dialog-review-controlled-document">
          <DialogHeader><DialogTitle>Record controlled document review</DialogTitle><DialogDescription>This writes an immutable Owner lifecycle decision for the selected document version.</DialogDescription></DialogHeader>
          <div className="space-y-3"><div><Label>Lifecycle status</Label><Select value={reviewForm.status} onValueChange={(value) => setReviewForm({ ...reviewForm, status: value })}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="under_review">Under review</SelectItem><SelectItem value="approved">Approved</SelectItem><SelectItem value="rejected">Rejected</SelectItem><SelectItem value="retired">Retired</SelectItem></SelectContent></Select></div><div><Label>Disposition code</Label><Input value={reviewForm.disposition} onChange={(e) => setReviewForm({ ...reviewForm, disposition: e.target.value })} placeholder="owner-review-complete" /></div></div>
          <DialogFooter><Button variant="outline" onClick={() => setReviewDocumentId(null)}>Cancel</Button><Button onClick={() => reviewControlledDocument.mutate()} disabled={!reviewForm.disposition.trim() || reviewControlledDocument.isPending}>{reviewControlledDocument.isPending && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}Record review</Button></DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!sanitizeDocumentId} onOpenChange={(open) => !open && setSanitizeDocumentId(null)}>
        <DialogContent className="max-w-lg" data-testid="dialog-approve-sanitized-knowledge">
          <DialogHeader><DialogTitle>Approve sanitized knowledge</DialogTitle><DialogDescription>Only a separately stored sanitized-artifact identifier and checksum are accepted. Source text is never submitted to this endpoint.</DialogDescription></DialogHeader>
          <div className="space-y-3"><div><Label>Sanitized artifact reference</Label><Input value={sanitizeForm.sanitizedArtifactReference} onChange={(e) => setSanitizeForm({ ...sanitizeForm, sanitizedArtifactReference: e.target.value })} placeholder="sanitized-migration-summary-v1" /></div><div><Label>Sanitized artifact SHA-256</Label><Input value={sanitizeForm.sanitizedChecksumSha256} onChange={(e) => setSanitizeForm({ ...sanitizeForm, sanitizedChecksumSha256: e.target.value })} placeholder="64-character SHA-256 checksum" /></div></div>
          <DialogFooter><Button variant="outline" onClick={() => setSanitizeDocumentId(null)}>Cancel</Button><Button onClick={() => approveSanitizedKnowledge.mutate()} disabled={!sanitizeForm.sanitizedArtifactReference.trim() || !/^[a-f0-9]{64}$/i.test(sanitizeForm.sanitizedChecksumSha256.trim()) || approveSanitizedKnowledge.isPending}>{approveSanitizedKnowledge.isPending && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}Approve sanitized knowledge</Button></DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={newProjectOpen} onOpenChange={setNewProjectOpen}>
        <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto" data-testid="dialog-create-migration-project">
          <DialogHeader><DialogTitle>Create custom migration project</DialogTitle><DialogDescription>Create a planning-only draft. No source rows, accounts, cohorts, logins, carrier identities, or services will be created.</DialogDescription></DialogHeader>
          <div className="space-y-4"><div><Label>Name</Label><Input value={projectForm.name} onChange={(e) => setProjectForm({ ...projectForm, name: e.target.value })} placeholder="Source → Target migration" /></div><div className="grid gap-4 md:grid-cols-2"><div><Label>Source contract</Label><Input value={projectForm.sourceContract} onChange={(e) => setProjectForm({ ...projectForm, sourceContract: e.target.value })} placeholder="Vendor-verified contract" /></div><div><Label>Target contract</Label><Input value={projectForm.targetContract} onChange={(e) => setProjectForm({ ...projectForm, targetContract: e.target.value })} placeholder="Approved target contract" /></div></div><div className="grid gap-4 md:grid-cols-2"><div><Label>Brand ID (optional)</Label><Input value={projectForm.brandId} onChange={(e) => setProjectForm({ ...projectForm, brandId: e.target.value })} /></div><div><Label>Environment</Label><Select value={projectForm.environment} onValueChange={(value) => setProjectForm({ ...projectForm, environment: value })}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="staging">Staging</SelectItem><SelectItem value="production">Production metadata only</SelectItem></SelectContent></Select></div></div><div><Label>Membership policy (optional)</Label><Textarea value={projectForm.membershipPolicy} onChange={(e) => setProjectForm({ ...projectForm, membershipPolicy: e.target.value })} rows={4} placeholder="Selection and grouping rules; unknown values remain unknown." /></div></div>
          <DialogFooter><Button variant="outline" onClick={() => setNewProjectOpen(false)}>Cancel</Button><Button onClick={() => createProject.mutate()} disabled={!projectForm.name.trim() || !projectForm.sourceContract.trim() || !projectForm.targetContract.trim() || createProject.isPending}>{createProject.isPending && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}Create draft project</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
