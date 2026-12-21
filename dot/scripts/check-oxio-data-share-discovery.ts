/**
 * Explicit read-only production diagnostic. Does not import the app, DB,
 * subscriber collector, workers, or shared OXIO activation configuration.
 * Usage: npx tsx scripts/check-oxio-data-share-discovery.ts --discover-production
 */
import { writeFile } from "node:fs/promises";
import {
  createDataShareTransport,
  discoverLiveDataShareTemplates,
  DataShareTransportError,
  DATA_SHARE_API_ORIGIN,
  DATA_SHARE_TEMPLATES_PATH,
} from "../server/oxio-data-share-transport";
import type { DataShareTransport } from "../server/oxio-data-share";

async function main() {
  if (process.argv.length !== 3 || process.argv[2] !== "--discover-production") {
    throw new Error("Explicit --discover-production is required; no request was sent");
  }
  const startedAt = new Date().toISOString();
  let requests = 0;
  let inventory: Awaited<ReturnType<typeof discoverLiveDataShareTemplates>> | null = null;
  let failure: { kind: string; reason?: string; status?: number; contentType?: string; hasNext?: boolean } | null = null;
  try {
    const dedicated = createDataShareTransport();
    const readonlyTransport: DataShareTransport = {
      async requestPage(method, path) {
        if (method !== "GET" || path.split("?")[0] !== DATA_SHARE_TEMPLATES_PATH) {
          throw new Error("Read-only discovery boundary");
        }
        requests++;
        return dedicated.requestPage!(method, path);
      },
      async request() { throw new Error("Only paginated discovery is permitted"); },
      async download() { throw new Error("Downloads are not permitted during discovery"); },
    };
    inventory = await discoverLiveDataShareTemplates(readonlyTransport);
  } catch (error) {
    failure = {
      kind: "discovery-unavailable",
      ...(error instanceof DataShareTransportError ? { reason: error.message } : {}),
      ...(error instanceof DataShareTransportError ? error.metadata : {}),
    };
  }
  const findings = {
    startedAt,
    completedAt: new Date().toISOString(),
    origin: DATA_SHARE_API_ORIGIN,
    endpoint: DATA_SHARE_TEMPLATES_PATH,
    credentialSource: "dedicated-production-data-api-pair",
    configuredProductionBrandPresent: Boolean(process.env.OXIO_PROD_BRAND_ID?.trim()),
    brandIdentityVerified: false,
    credentialScopeVerified: false,
    requests,
    retries: 0,
    discovery: inventory ? "live" : "unavailable",
    inventory,
    failure,
    historicalInventory: {
      file: "docs/oxio-data-share-templates.json",
      fetchedAt: "2026-09-12T12:48:31.136Z",
      templateCount: 9,
      currentAvailability: "not-established-by-history",
    },
    report: {
      status: "not-requested",
      reason: inventory ? "independent-brand-scope-and-provider-contract-review-required" : "discovery-failed",
      columns: null,
      rowCount: null,
      aggregates: null,
    },
    resourcesCreated: { queries: 0, schedules: 0, reports: 0 },
    cleanup: "not-needed-no-mutations-attempted",
  };
  await writeFile("docs/oxio-data-share-discovery-latest.json", JSON.stringify(findings, null, 2) + "\n");
  console.log(JSON.stringify(findings, null, 2));
  // Nonzero distinguishes an unavailable discovery from a valid empty catalogue.
  if (!inventory) process.exitCode = 2;
}

main().catch(() => {
  console.error("Data Share diagnostic could not finish; no private error details retained.");
  process.exitCode = 1;
});