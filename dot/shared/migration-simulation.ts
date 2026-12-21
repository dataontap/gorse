import { z } from "zod";

/**
 * Contract for the isolated synthetic-population capability.  These values
 * describe fictional source observations only; they are never credentials,
 * target identities, provider outcomes, or authority to dispatch a migration.
 */
export const simulationScenarioVersion = "synthetic-population-v2" as const;
export const initialSimulationSeedKeys = [
  "task-858-legacy-brandvno-boss-kv",
  "task-858-melissa-mexico-boss-kv",
] as const;

export const simulationSegmentSchema = z.enum(["consumer", "business", "other_wireless"]);
export const simulationLifecycleSchema = z.enum([
  "active", "pending_activation", "suspended", "expired", "terminated",
  "porting", "fraud_hold", "unknown",
]);
export const simulationProgressSchema = z.enum([
  "simulated_completed", "simulated_in_progress", "pending",
  "held_for_review", "failed_retry",
]);
export const simulationLineTypeSchema = z.enum(["handset", "data_only", "fwa", "iot"]);
export const simulationRunStateSchema = z.enum([
  "queued", "running", "partial", "awaiting_canonical_bridge", "complete",
  "failed", "cancel_requested", "clearing", "awaiting_canonical_cleanup", "cleared",
]);

export const simulationCapacityMeasurementSchema = z.object({
  /** Measured free storage for the exact disposable/target database context. */
  measuredAvailableBytes: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  measuredAt: z.string().datetime(),
  measurementContext: z.string().trim().min(20).max(500),
  /** Documents an intentional estimate override; it never invents capacity. */
  explicitOverrideReason: z.string().trim().min(20).max(500).optional(),
}).strict();

export const simulationCatalogSelectionSchema = z.object({
  commercialTemplateId: z.string().uuid(),
  commercialRevisionId: z.string().uuid(),
  stableKey: z.string().trim().min(1).max(240),
  revision: z.number().int().positive(),
  lifecycleStatus: z.enum(["active", "quarantined"]),
  marketScope: z.enum(["global", "source_market_only", "unknown"]),
  targetMappingStatus: z.enum(["verified", "missing", "quarantined", "unknown"]),
  sourceIllustrationOnly: z.boolean(),
}).strict().superRefine((selection, ctx) => {
  if (selection.lifecycleStatus === "quarantined" && !selection.sourceIllustrationOnly) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Quarantined catalog revisions are source-plan illustrations only" });
  }
  if (selection.marketScope !== "global" && !selection.sourceIllustrationOnly) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Brand-unbound simulations may only assign global catalog offerings" });
  }
});

export const simulationStartSchema = z.object({
  scenarioVersion: z.literal(simulationScenarioVersion).default(simulationScenarioVersion),
  /** Owner confirms the measured server quota result shown by GET status. */
  capacityConfirmed: z.literal(true),
  /** Owner-selected, read-only catalog revisions. The server re-reads and pins them. */
  catalogRevisionIds: z.array(z.string().uuid()).min(1).max(20),
}).strict();

export const simulationClearSchema = z.object({
  confirmation: z.literal("CLEAR_SIMULATION_AND_START_REAL"),
  confirmProjectId: z.string().uuid(),
  expectedFence: z.number().int().nonnegative(),
}).strict();
export const simulationResumeSchema = z.object({
  expectedFence: z.number().int().nonnegative(),
}).strict();
export const simulationStartRealSchema = simulationClearSchema.extend({
  runId: z.string().uuid(),
}).strict();

export type SimulationCatalogSelection = z.infer<typeof simulationCatalogSelectionSchema>;
export type SimulationCapacityMeasurement = z.infer<typeof simulationCapacityMeasurementSchema>;
export type SimulationStartInput = z.infer<typeof simulationStartSchema>;
export type SimulationClearInput = z.infer<typeof simulationClearSchema>;
export type SimulationResumeInput = z.infer<typeof simulationResumeSchema>;
export type SimulationStartRealInput = z.infer<typeof simulationStartRealSchema>;

export type MigrationSimulationStatus = {
  projectId: string;
  allowed: boolean;
  executionMode: "simulation" | "real";
  fence: number;
  capacity: {
    source: "server_quota" | "explicit_measured_override" | "unavailable";
    quotaBytes: number | null;
    databaseBytes: number | null;
    reserveBytes: number | null;
    usableQuotaHeadroomBytes: number | null;
    isOsFreeSpace: false;
    note: string;
  };
  activeRun: null | {
    id: string;
    state: z.infer<typeof simulationRunStateSchema>;
    scenarioVersion: string;
    generatedUsers: number;
    generatedLines: number;
    generatedAccounts: number;
    targetUsers: number;
    targetLines: number;
    targetAccounts: number;
    canonicalIngestionJobId: string | null;
    canonicalBoundaryState: "not_started" | "pending" | "attached" | "cleared";
    capacity: {
      requiredBytes: number;
      measuredAvailableBytes: number | null;
      sufficient: boolean | null;
      measurementContext: string | null;
    };
    catalog: SimulationCatalogSelection[];
    distributions: {
      segments: Record<string, number>;
      lifecycle: Record<string, number>;
      progress: Record<string, number>;
      lineTypes: Record<string, number>;
    };
    waves: Array<{ id: string; waveNumber: number; name: string; state: string; userCount: number; startedAt: string | null; completedAt: string | null }>;
    exceptions: Array<{ code: string; disposition: string; count: number }>;
    checkpoints: Array<{ id: string; kind: string; state: string; checkpoint: Record<string, unknown>; attempts: number; updatedAt: string | null }>;
    cohorts: Array<{
      id: string; name: string; status: string;
      snapshots: Array<{ id: string; sourceWatermark: string; memberCount: number }>;
      simulationSummary?: {
        sourceWatermark: string; eligible: number; blocked: number; unknown: number; total: number; calculatedAt: string | null;
      };
    }>;
  };
  synthetic: true;
  liveWritesEnabled: false;
  target?: { users: number; accounts: number; lines: number };
  generated?: { users: number; accounts: number; lines: number };
  counts?: { users: number; accounts: number; lines: number };
  progress?: Array<{ key: string; label: string; count: number; percent: number }>;
  distributions?: {
    segments: Array<{ key: string; label: string; count: number; percent: number }>;
    lifecycles: Array<{ key: string; label: string; count: number; percent: number }>;
    lineTypes: Array<{ key: string; label: string; count: number; percent: number }>;
    plans: Array<{ key: string; label: string; revision: number; count: number; percent: number }>;
    catalogGaps: Array<{ key: string; label: string; count: number }>;
  };
  waves?: Array<{ id: string; name: string; status: string; userCount: number; users: number; percent: number; startedAt: string | null; completedAt: string | null; exceptions: number }>;
  exceptions?: Array<{ id: string; code: string; status: string; message: string; count: number; exampleRecovery: string }>;
  checkpoints?: Array<{ id: string; kind: string; state: string; checkpoint: Record<string, unknown>; attempts: number; updatedAt: string | null }>;
  cohorts?: Array<{
    id: string; name: string; status: string;
    snapshots: Array<{ id: string; sourceWatermark: string; memberCount: number }>;
    simulationSummary?: {
      sourceWatermark: string; eligible: number; blocked: number; unknown: number; total: number; calculatedAt: string | null;
    };
  }>;
};

/** Deterministic distributions used by SQL generation and fixture tests. */
export const simulationDefaults = {
  [initialSimulationSeedKeys[0]]: {
    users: 10_000, lines: 11_000,
    segments: { consumer: 80, business: 15, other_wireless: 5 },
    progress: { simulated_completed: 45, simulated_in_progress: 15, pending: 30, held_for_review: 8, failed_retry: 2 },
  },
  [initialSimulationSeedKeys[1]]: {
    users: 100_000, lines: 110_000,
    segments: { consumer: 85, business: 10, other_wireless: 5 },
    progress: { simulated_completed: 20, simulated_in_progress: 10, pending: 60, held_for_review: 8, failed_retry: 2 },
  },
  lifecycle: {
    active: 70, pending_activation: 8, suspended: 7, expired: 5,
    terminated: 4, porting: 3, fraud_hold: 1, unknown: 2,
  },
} as const;
