// Per-brand developer onboarding + launch readiness aggregation (Task #519).
//
// Joins brands with developer API credentials (status-only, per environment),
// integration test checklists, wholesale contracts, payment methods, and
// network configs into a single launch-readiness checklist. Used by:
//   - GET /api/admin/brand-management/developer-onboarding (routes.ts)
//   - the Brand Onboarding agent's onboarding_status tool (ai-tools/registry.ts)
//
// SECURITY: never returns credential values — only "configured" booleans.

import { db } from "@shared/db";
import { sql } from "drizzle-orm";
import {
  developerApiCredentials,
  developerTestChecklists,
  developerTestCases,
} from "@shared/schema";
import {
  getOrganizations,
  getBrands,
  getBrandsByOrganization,
  getWholesaleContracts,
  getBrandNetworkConfigs,
} from "./storage";

export const API_ENVIRONMENTS = ["dev", "staging", "sandbox", "production"] as const;
export type ApiEnvironment = (typeof API_ENVIRONMENTS)[number];

export interface ChecklistItem {
  key: string;
  label: string;
  done: boolean;
  detail: string;
  // Where to fix the gap: a Brand Management tab or the Developers page.
  fix: "brands" | "wholesale-contracts" | "payment-methods" | "network-config" | "developers";
}

export interface BrandDeveloperOnboarding {
  brandId: string;
  brandName: string;
  brandStatus: string | null;
  organization: string | null;
  credentials: Record<ApiEnvironment, boolean>;
  configuredEnvCount: number;
  tests: {
    hasChecklist: boolean;
    total: number;
    passed: number;
    failed: number;
    notTested: number;
  };
  checklist: ChecklistItem[];
  missing: string[];
  readiness: "ready" | "in_progress" | "not_started";
}

/**
 * Compute developer onboarding + launch readiness for every brand visible to
 * the caller. Pass `scopeOrgId` (a partner's organization id) to restrict to
 * that organization's brands; pass null/undefined for admin/owner (all brands).
 */
export async function computeDeveloperOnboarding(
  scopeOrgId?: string | null,
): Promise<BrandDeveloperOnboarding[]> {
  const [orgs, brands, contracts, methods, netConfigs, creds, checklists, cases] =
    await Promise.all([
      getOrganizations(),
      scopeOrgId ? getBrandsByOrganization(scopeOrgId) : getBrands(),
      getWholesaleContracts(),
      // neon-http misparses boolean columns via drizzle .select() (they read
      // as false); recover is_default with an ::int cast in raw SQL.
      db.execute(sql`SELECT brand_id, is_default::int AS is_default, status FROM brand_payment_methods`),
      getBrandNetworkConfigs(),
      db.select({
        brandId: developerApiCredentials.brandId,
        environment: developerApiCredentials.environment,
        clientId: developerApiCredentials.clientId,
        clientSecret: developerApiCredentials.clientSecret,
        apiKey: developerApiCredentials.apiKey,
        authToken: developerApiCredentials.authToken,
      }).from(developerApiCredentials),
      db.select().from(developerTestChecklists),
      db.select({
        checklistId: developerTestCases.checklistId,
        status: developerTestCases.status,
      }).from(developerTestCases),
    ]);

  const orgById = new Map((orgs as any[]).map((o: any) => [o.id, o.name]));

  // brandId -> set of configured environments (status only, never values).
  const configuredEnvs = new Map<string, Set<ApiEnvironment>>();
  for (const c of creds) {
    const env = String(c.environment || "").toLowerCase() as ApiEnvironment;
    if (!API_ENVIRONMENTS.includes(env)) continue;
    const hasAnyValue = !!(c.clientId || c.clientSecret || c.apiKey || c.authToken);
    if (!hasAnyValue) continue;
    if (!configuredEnvs.has(c.brandId)) configuredEnvs.set(c.brandId, new Set());
    configuredEnvs.get(c.brandId)!.add(env);
  }

  // checklistId -> brandId, then brandId -> test case status counts.
  const checklistBrand = new Map<string, string>();
  for (const cl of checklists) checklistBrand.set(cl.id, cl.brandId);
  const testCounts = new Map<string, { total: number; passed: number; failed: number; notTested: number }>();
  for (const tc of cases) {
    const brandId = checklistBrand.get(tc.checklistId);
    if (!brandId) continue;
    if (!testCounts.has(brandId)) testCounts.set(brandId, { total: 0, passed: 0, failed: 0, notTested: 0 });
    const bucket = testCounts.get(brandId)!;
    bucket.total += 1;
    if (tc.status === "pass") bucket.passed += 1;
    else if (tc.status === "fail") bucket.failed += 1;
    else bucket.notTested += 1;
  }
  const brandsWithChecklist = new Set(checklists.map((cl) => cl.brandId));

  return (brands as any[]).map((b: any) => {
    const envs = configuredEnvs.get(b.id) ?? new Set<ApiEnvironment>();
    const credentials = Object.fromEntries(
      API_ENVIRONMENTS.map((env) => [env, envs.has(env)]),
    ) as Record<ApiEnvironment, boolean>;
    const configuredEnvCount = envs.size;

    const counts = testCounts.get(b.id) ?? { total: 0, passed: 0, failed: 0, notTested: 0 };
    const hasChecklist = brandsWithChecklist.has(b.id);

    const brandContracts = (contracts as any[]).filter((c: any) => c.brandId === b.id);
    const methodRows: any[] = Array.isArray(methods) ? methods : ((methods as any)?.rows ?? []);
    const brandMethods = methodRows.filter((m: any) => m.brand_id === b.id);
    const brandNetConfigs = (netConfigs as any[]).filter((c: any) => c.brandId === b.id);

    const hasOrg = !!b.organizationId;
    const hasActiveContract = brandContracts.some((c: any) => c.status === "active");
    const hasDefaultPayment = brandMethods.some((m: any) => Number(m.is_default) === 1 && m.status === "active");
    const hasNetworkConfig = brandNetConfigs.length > 0;
    const hasCredentials = configuredEnvCount > 0;
    const testsDone = counts.total > 0 && counts.failed === 0 && counts.notTested === 0;

    const checklist: ChecklistItem[] = [
      {
        key: "organization",
        label: "Organization link",
        done: hasOrg,
        detail: hasOrg
          ? `Linked to ${orgById.get(b.organizationId) ?? "an organization"}`
          : "Brand is not linked to an organization",
        fix: "brands",
      },
      {
        key: "wholesale_contract",
        label: "Active wholesale contract",
        done: hasActiveContract,
        detail: hasActiveContract
          ? `${brandContracts.filter((c: any) => c.status === "active").length} active of ${brandContracts.length} contract(s)`
          : brandContracts.length
            ? `${brandContracts.length} contract(s) present, none active`
            : "No wholesale contract",
        fix: "wholesale-contracts",
      },
      {
        key: "payment_method",
        label: "Default payment method",
        done: hasDefaultPayment,
        detail: hasDefaultPayment
          ? "Active default payment method set"
          : brandMethods.length
            ? `${brandMethods.length} method(s) present, no active default`
            : "No payment method",
        fix: "payment-methods",
      },
      {
        key: "network_config",
        label: "Network configuration",
        done: hasNetworkConfig,
        detail: hasNetworkConfig
          ? `${brandNetConfigs.length} network config(s)`
          : "No network configuration",
        fix: "network-config",
      },
      {
        key: "api_credentials",
        label: "API credentials",
        done: hasCredentials,
        detail: hasCredentials
          ? `Configured for ${configuredEnvCount} of ${API_ENVIRONMENTS.length} environment(s): ${API_ENVIRONMENTS.filter((e) => envs.has(e)).join(", ")}`
          : "No API credentials configured in any environment",
        fix: "developers",
      },
      {
        key: "integration_tests",
        label: "Integration tests passing",
        done: testsDone,
        detail: hasChecklist
          ? `${counts.passed} passed, ${counts.failed} failed, ${counts.notTested} not tested (of ${counts.total})`
          : "No integration test checklist",
        fix: "developers",
      },
    ];

    const missing = checklist.filter((i) => !i.done).map((i) => i.label);
    const doneCount = checklist.length - missing.length;
    const readiness: BrandDeveloperOnboarding["readiness"] =
      missing.length === 0 ? "ready" : doneCount === 0 ? "not_started" : "in_progress";

    return {
      brandId: b.id,
      brandName: b.name,
      brandStatus: b.status ?? null,
      organization: b.organizationId ? orgById.get(b.organizationId) ?? null : null,
      credentials,
      configuredEnvCount,
      tests: {
        hasChecklist,
        total: counts.total,
        passed: counts.passed,
        failed: counts.failed,
        notTested: counts.notTested,
      },
      checklist,
      missing,
      readiness,
    };
  });
}
