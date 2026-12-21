import {
  getCaptivePortalReadiness,
  type CaptivePortalContext,
  type CaptivePortalEnvironment,
  type CaptivePortalHistoryLink,
  type CaptivePortalPreview,
} from "@shared/captive-portal";
import {
  CaptivePortalScopeError,
  getCaptivePortalSettings,
  resolveCanonicalPortalLine,
} from "./captive-portal-store";

export { CaptivePortalScopeError };

type CaptivePortalContextInput = {
  userId: string;
  environment: CaptivePortalEnvironment;
  requestedLineId?: string;
  requestedBrandId?: string;
};

export type CaptivePortalContextDeps = {
  resolveLine: typeof resolveCanonicalPortalLine;
  getSettings: typeof getCaptivePortalSettings;
};

const productionContextDeps: CaptivePortalContextDeps = {
  resolveLine: resolveCanonicalPortalLine,
  getSettings: getCaptivePortalSettings,
};

const LOCAL_HISTORY_LINK: CaptivePortalHistoryLink = {
  href: "/api/v1/me/oxio/history",
  label: "line_action_history",
  source: "local",
  coverage: "local_user_verified_line_scope_unverified",
};

function actionAvailability(
  enabledByPolicy: boolean,
  portalEnabled: boolean,
) {
  return {
    enabledByPolicy,
    eligible: "unknown" as const,
    available: false as const,
    reason: !portalEnabled
      ? ("portal_disabled" as const)
      : !enabledByPolicy
        ? ("action_disabled_by_policy" as const)
        : ("provider_contract_incomplete" as const),
  };
}

/**
 * Build a read-only line context. No provider calls, cache writes, refresh
 * stamps, event claims, or other mutations occur here. A future adapter can
 * be inserted only after the readiness contract is authoritative.
 */
export function createCaptivePortalContextBuilder(
  overrides: Partial<CaptivePortalContextDeps> = {},
) {
  const deps = { ...productionContextDeps, ...overrides };
  return async function buildCaptivePortalContext(input: CaptivePortalContextInput): Promise<CaptivePortalContext> {
    const line = await deps.resolveLine(
      input.userId,
      input.environment,
      input.requestedLineId,
      input.requestedBrandId,
    );
    const configuration = await deps.getSettings(line.brandId, input.environment);
    const readiness = getCaptivePortalReadiness(input.environment);
    const localHistoryEnabled =
      configuration.enabled && configuration.subscriberSections.history;

    return {
      brandId: line.brandId,
      environment: input.environment,
      // The requested policy scope is also required to match the authoritative
      // nonarchived oxio_lines.oxio_environment value during line resolution.
      environmentScope: {
        requested: input.environment,
        source: "canonical_line_environment",
        canonicalLineEnvironment: line.environment,
      },
      line: {
        lineId: line.lineId,
        ownership: "self",
      },
      configuration,
      readiness,
      source: {
        kind: "none",
        status: "blocked",
        code: "missing_authoritative_response_definition",
        freshness: "unknown",
        fetchedAt: null,
      },
      consumption: null,
      actions: {
        top_up: actionAvailability(
          configuration.actions.top_up,
          configuration.enabled,
        ),
        change_subscription: actionAvailability(
          configuration.actions.change_subscription,
          configuration.enabled,
        ),
      },
      history: {
        available: localHistoryEnabled,
        links: localHistoryEnabled ? [LOCAL_HISTORY_LINK] : [],
        reason: localHistoryEnabled ? null : "history_not_verified",
      },
    };
  };
}

export const buildCaptivePortalContext = createCaptivePortalContextBuilder();

export function buildCaptivePortalPreview(input: {
  brandId: string;
  environment: CaptivePortalEnvironment;
  configuration: Awaited<ReturnType<typeof getCaptivePortalSettings>>;
}): CaptivePortalPreview {
  const readiness = getCaptivePortalReadiness(input.environment);
  return {
    brandId: input.brandId,
    environment: input.environment,
    configuration: input.configuration,
    readiness,
    enforcement: {
      status: input.configuration.enabled ? "blocked" as const : "not_enabled" as const,
      message: input.configuration.enabled
        ? "Saved policy is not carrier enforcement; no documented enforcement API is enabled."
        : "Captive portal policy is disabled.",
    },
    currentConsumption: {
      status: "blocked" as const,
      value: null,
      reason: "missing_authoritative_response_definition" as const,
    },
    actions: {
      top_up: actionAvailability(
        input.configuration.actions.top_up,
        input.configuration.enabled,
      ),
      change_subscription: actionAvailability(
        input.configuration.actions.change_subscription,
        input.configuration.enabled,
      ),
    },
    history: {
      available: false,
      links: [],
      reason: "history_not_verified" as const,
    },
  };
}