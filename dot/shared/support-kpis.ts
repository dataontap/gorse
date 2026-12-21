import { z } from "zod";

/**
 * Public, aggregate-only contract for the scoped Support KPI projection.
 * This module intentionally has no ticket, member, subscriber, or free-text
 * shapes: consumers cannot accidentally treat this endpoint as a drill-down.
 */
export const SUPPORT_KPI_ENVIRONMENTS = ["staging", "production"] as const;
export const SUPPORT_KPI_GRANULARITIES = ["hour", "day"] as const;

const optionalId = z.string().uuid().optional();

export const supportKpiQuerySchema = z.object({
  organizationId: optionalId,
  brandId: optionalId,
  projectId: optionalId,
  cohortId: optionalId,
  snapshotId: optionalId,
  environment: z.enum(SUPPORT_KPI_ENVIRONMENTS).optional(),
  start: z.string().datetime({ offset: true }),
  end: z.string().datetime({ offset: true }),
  granularity: z.enum(SUPPORT_KPI_GRANULARITIES).default("day"),
}).strict().superRefine((value, ctx) => {
  const start = new Date(value.start);
  const end = new Date(value.end);
  if (end <= start) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["end"], message: "end must be after start" });
  if (end.getTime() - start.getTime() > 366 * 24 * 60 * 60 * 1000) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["end"], message: "window may not exceed 366 days" });
  }
  if (value.granularity === "hour" && end.getTime() - start.getTime() > 31 * 24 * 60 * 60 * 1000) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["granularity"], message: "hourly windows may not exceed 31 days" });
  }
  if (value.snapshotId && !value.projectId) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["snapshotId"], message: "snapshotId requires projectId" });
  }
  if (value.cohortId && !value.projectId) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["cohortId"], message: "cohortId requires projectId" });
  }
});

export type SupportKpiQuery = z.infer<typeof supportKpiQuerySchema>;

export type SupportKpiCoverage = {
  status: "complete" | "partial" | "unavailable";
  eligibleSnapshotMembers: number | null;
  canonicalLinkedMembers: number | null;
  unlinkedMembers: number | null;
  ambiguousCustomers: number;
  syntheticMembersExcluded: number;
  reason: string | null;
};

export type SupportKpiCards = {
  eligibleCustomers: number;
  customersWithTickets: number;
  affectedCustomerPct: number | null;
  tickets: number;
  ticketsPer100Customers: number | null;
  repeatContactCustomers: number;
  activeTickets: number | null;
  resolvedTickets: number;
  resolutionEligibleTickets: number;
  resolutionDurationEligibleTickets: number;
  resolutionRatePct: number | null;
  avgResolutionHours: number | null;
  slaEligibleTickets: number;
  slaMetTickets: number;
  slaMetRatePct: number | null;
};

export type SupportKpiResponse = {
  generatedAt: string;
  scope: {
    organizationId: string | null;
    brandId: string | null;
    projectId: string | null;
    cohortId: string | null;
    snapshotId: string | null;
    environment: (typeof SUPPORT_KPI_ENVIRONMENTS)[number] | null;
    breadcrumbs: string[];
    snapshot: { id: string; cohortId: string; version: number } | null;
    snapshotVersions: Array<{ id: string; cohortId: string; version: number }>;
  };
  window: {
    start: string;
    end: string;
    previousStart: string;
    previousEnd: string;
    timezone: "UTC";
    granularity: (typeof SUPPORT_KPI_GRANULARITIES)[number];
  };
  population: {
    definition: string;
    historicalSemantics: "fixed_current_population";
    provenance: string;
  };
  coverage: SupportKpiCoverage;
  cards: SupportKpiCards;
  previous: SupportKpiCards;
  comparison: {
    affectedCustomerPercentagePointChange: number | null;
    ticketsPer100CustomersChange: number | null;
    ticketsChangePct: number | null;
  };
  trend: Array<{
    start: string;
    tickets: number;
    customersWithTickets: number;
    affectedCustomerPct: number | null;
    ticketsPer100Customers: number | null;
  }>;
  breakdowns: {
    category: Array<{ key: string; tickets: number; customers: number }>;
    status: Array<{ key: string; tickets: number; customers: number }>;
    organization: Array<{ key: string; tickets: number; customers: number }>;
    brand: Array<{ key: string; tickets: number; customers: number }>;
    project: Array<{ key: string; tickets: number; customers: number }>;
    cohort: Array<{ key: string; tickets: number; customers: number }>;
  };
};

export const supportKpiScopesResponseSchema = z.object({
  organizations: z.array(z.object({ id: z.string().uuid(), label: z.string() })),
  brands: z.array(z.object({ id: z.string().uuid(), organizationId: z.string().uuid(), label: z.string() })),
  projects: z.array(z.object({
    id: z.string().uuid(), brandId: z.string().uuid(),
    environment: z.enum(SUPPORT_KPI_ENVIRONMENTS), label: z.string(),
  })),
  cohorts: z.array(z.object({
    id: z.string().uuid(), projectId: z.string().uuid(), label: z.string(),
  })),
  snapshots: z.array(z.object({
    id: z.string().uuid(), projectId: z.string().uuid(), cohortId: z.string().uuid(),
    version: z.number().int().positive(), environment: z.enum(SUPPORT_KPI_ENVIRONMENTS), label: z.string(),
  })),
});

export type SupportKpiScopesResponse = z.infer<typeof supportKpiScopesResponseSchema>;