import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { BrandPortalPolicySummary } from "../client/src/components/captive-portal-settings";
import { captivePortalPolicySchema, type CaptivePortalConfigurationResponse } from "../shared/captive-portal";
import { projectPortalPolicy } from "../client/src/components/captive-portal-settings";

function response(environment: "staging" | "production", enabled: boolean): CaptivePortalConfigurationResponse {
  return {
    configuration: {
      id: null, brandId: "brand-sable", environment, version: 1, saved: false, updatedAt: null, updatedByUserId: null,
      enabled, intent: enabled ? "redirect" : "stop_data", portalUrl: enabled ? "https://portal.sable.example/usage" : null,
      allowedHosts: enabled ? ["portal.sable.example"] : [],
      subscriberSections: { consumption: enabled, plan: enabled, actions: false, history: false },
      actions: { top_up: false, change_subscription: false },
      refresh: { intervalSeconds: 300, staleAfterSeconds: 900 },
      webhook: { enabled: false, eventTypes: [] },
    },
    readiness: {
      overall: "blocked", environment,
      v3Consumption: { status: "blocked", code: "missing_authoritative_response_definition", message: "blocked" },
      webhookRefresh: { status: "blocked", code: "missing_receiver_auth_definition", message: "blocked", documentedEventTypes: [] },
      carrierEnforcement: { status: "blocked", code: "no_supported_carrier_enforcement_api", message: "blocked" },
    },
    enforcement: { status: enabled ? "blocked" : "not_enabled", message: "policy only" },
  };
}

function renderPolicy(environment: "staging" | "production", enabled: boolean) {
  const client = new QueryClient();
  client.setQueryData(["/api/v1/me/captive-portal/policy", "brand-sable", environment], response(environment, enabled));
  return renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(BrandPortalPolicySummary, { brandId: "brand-sable", initialEnvironment: environment })));
}

describe("rendered brand portal policy", () => {
  it("projects a loaded settings DTO with metadata into a strict editable policy", () => {
    const actualReadResponse = response("production", true);
    actualReadResponse.configuration = {
      ...actualReadResponse.configuration,
      id: "setting-47",
      version: 7,
      saved: true,
      updatedAt: "2026-04-23T10:20:00.000Z",
      updatedByUserId: "owner-11",
    };
    const editedPolicy = {
      ...projectPortalPolicy(actualReadResponse.configuration),
      webhook: { enabled: false, eventTypes: ["USAGE_TRIGGER_HIT"] },
    };
    const parsed = captivePortalPolicySchema.safeParse(editedPolicy);
    assert.equal(parsed.success, true);
    assert.equal("version" in editedPolicy, false);
    assert.equal("updatedByUserId" in editedPolicy, false);
  });

  it("renders the selected brand's disabled staging default without inventing enforcement", () => {
    const html = renderPolicy("staging", false);
    assert.match(html, /Disabled/);
    assert.match(html, /Stop data/);
    assert.match(html, /Carrier enforcement: blocked/);
  });

  it("keeps brand/environment query state isolated when a production policy differs", () => {
    const staging = renderPolicy("staging", false);
    const production = renderPolicy("production", true);
    assert.match(staging, /Disabled/);
    assert.match(production, /Enabled/);
    assert.match(production, /https:\/\/portal\.sable\.example\/usage/);
  });
});