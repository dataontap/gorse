import { z } from "zod";

export const bossRolloutStageSchema = z.enum([
  "simulation",
  "staging_readonly",
  "shadow",
  "staging_writes",
  "beta",
  "cutover",
  "killed",
]);
export type BossRolloutStage = z.infer<typeof bossRolloutStageSchema>;
export type BossEnvironment = "staging" | "production";

const environmentSchema = z.enum(["staging", "production"]);
const brandIdSchema = z.string().trim().min(1).max(64).regex(/^[A-Z0-9][A-Z0-9_-]*$/);

export interface BossConfig {
  stage: BossRolloutStage;
  environment: BossEnvironment;
  baseUrl: string | null;
  apiKey: string | null;
  apiSecret: string | null;
  brandId: string | null;
  timeoutMs: number;
  maxRetries: number;
  requestsPerSecond: number;
  /** Deliberate break-glass gate; false unless the exact env opt-in is present. */
  allowProductionWrites: boolean;
}

export interface BossCapabilities {
  reads: boolean;
  writes: boolean;
  shadowComparison: boolean;
  simulated: boolean;
  reason: string;
}

export function normalizeBossBaseUrl(raw: string): string {
  const value = raw.trim().replace(/\/+$/, "");
  const url = new URL(value);
  if (url.protocol !== "https:") throw new Error("BOSS base URL must use HTTPS");
  if (url.username || url.password || url.search || url.hash) {
    throw new Error("BOSS base URL must not contain credentials, query, or fragment");
  }
  return url.toString().replace(/\/$/, "");
}

export function validateBossTarget(config: BossConfig): void {
  environmentSchema.parse(config.environment);
  if (config.brandId) brandIdSchema.parse(config.brandId);
  if (!config.baseUrl) return;
  const host = new URL(normalizeBossBaseUrl(config.baseUrl)).hostname.toLowerCase();
  const looksProduction = host === "gateway.oxio.com" || host.startsWith("production.");
  const looksNonProduction =
    host.startsWith("staging.") || host.startsWith("sandbox.") || host.includes("-staging.");
  if (config.environment === "production" && looksNonProduction) {
    throw new Error("BOSS production environment cannot use a staging/sandbox host");
  }
  if (config.environment === "staging" && looksProduction) {
    throw new Error("BOSS staging environment cannot use a production host");
  }
}

export function deriveBossCapabilities(config: BossConfig): BossCapabilities {
  validateBossTarget(config);
  const configured = Boolean(
    config.baseUrl && config.apiKey && config.apiSecret && config.brandId,
  );
  if (config.stage === "killed") {
    return { reads: false, writes: false, shadowComparison: false, simulated: true, reason: "kill switch is active" };
  }
  if (config.stage === "simulation") {
    return { reads: false, writes: false, shadowComparison: false, simulated: true, reason: "simulation is the safe default" };
  }
  if (!configured) {
    return { reads: false, writes: false, shadowComparison: false, simulated: true, reason: "BOSS target or credentials are incomplete" };
  }
  const reads = true;
  const shadowComparison = config.stage === "shadow";
  const stageAllowsWrites = ["staging_writes", "beta", "cutover"].includes(config.stage);
  const environmentAllowsWrites =
    config.environment === "staging" || config.allowProductionWrites === true;
  return {
    reads,
    writes: stageAllowsWrites && environmentAllowsWrites,
    shadowComparison,
    simulated: false,
    reason:
      stageAllowsWrites && environmentAllowsWrites
        ? "writes explicitly enabled for rollout stage and environment"
        : config.environment === "production" && stageAllowsWrites
          ? "production writes require explicit break-glass opt-in"
          : "rollout stage is read-only",
  };
}

function boundedInteger(raw: string | undefined, fallback: number, min: number, max: number): number {
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed >= min && parsed <= max ? parsed : fallback;
}

export function getBossConfig(env: NodeJS.ProcessEnv = process.env): BossConfig {
  const stage = bossRolloutStageSchema.catch("simulation").parse(env.BOSS_ROLLOUT_STAGE);
  const environment = environmentSchema.catch("staging").parse(env.BOSS_ENVIRONMENT);
  const baseUrl = env.BOSS_BASE_URL?.trim()
    ? normalizeBossBaseUrl(env.BOSS_BASE_URL)
    : null;
  const config: BossConfig = {
    stage,
    environment,
    baseUrl,
    apiKey: env.BOSS_API_KEY?.trim() || null,
    apiSecret: env.BOSS_API_SECRET?.trim() || null,
    brandId: env.BOSS_BRAND_ID?.trim() || null,
    timeoutMs: boundedInteger(env.BOSS_TIMEOUT_MS, 15_000, 1_000, 60_000),
    maxRetries: boundedInteger(env.BOSS_MAX_RETRIES, 2, 0, 3),
    requestsPerSecond: boundedInteger(env.BOSS_REQUESTS_PER_SECOND, 5, 1, 100),
    allowProductionWrites:
      env.BOSS_ALLOW_PRODUCTION_WRITES === "I_UNDERSTAND_THIS_PROVISIONS_REAL_SERVICES",
  };
  validateBossTarget(config);
  return config;
}

export function assertBossReadAllowed(config: BossConfig): void {
  const capability = deriveBossCapabilities(config);
  if (!capability.reads) throw new Error(`BOSS read blocked: ${capability.reason}`);
}

export function assertBossWriteAllowed(config: BossConfig): void {
  const capability = deriveBossCapabilities(config);
  if (!capability.writes) throw new Error(`BOSS write blocked: ${capability.reason}`);
}