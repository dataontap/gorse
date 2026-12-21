// Bridge that lets modules outside server/routes.ts (e.g. the Brand
// Onboarding agent tools in ai-tools/registry.ts) read the live, generated
// OpenAPI spec. routes.ts builds the full spec lazily inside registerRoutes
// (it walks the Express router), so it registers its accessor here at startup
// and consumers pull the spec through getOpenApiSpec() on demand.

type SpecProvider = () => unknown;

let provider: SpecProvider | null = null;

export function setOpenApiSpecProvider(fn: SpecProvider): void {
  provider = fn;
}

export function getOpenApiSpec(): any | null {
  if (!provider) return null;
  try {
    return provider();
  } catch (err) {
    console.error("[openapi-spec-provider] failed to build spec:", err);
    return null;
  }
}
