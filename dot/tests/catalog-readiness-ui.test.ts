import assert from "node:assert/strict";
import { describe, it } from "node:test";
import React from "react";
import { renderToString } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Router } from "wouter";
import { ReadinessPanel } from "../client/src/components/ops/ReadinessPanel";

describe("catalog readiness rendered matrix", () => {
  it("renders server checks as matrix columns instead of only blocker text", () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: Infinity } },
    });
    queryClient.setQueryData(["/api/auth/user"], { role: "admin" });
    queryClient.setQueryData(["/api/admin/brands"], []);
    queryClient.setQueryData(["/api/admin/catalog/readiness", "", "staging"], {
      brandId: null,
      environment: "staging",
      items: [{
        id: "commercial-1",
        name: "Global plan",
        readiness: {
          orderable: false,
          blockers: [{ code: "TECHNICAL_MAPPING_MISSING", message: "Technical mapping is required" }],
          checks: {
            commercialComplete: true,
            technicalValidated: false,
            compatible: true,
            bossReady: true,
            directTargetsReady: true,
          },
        },
      }],
    });

    const html = renderToString(
      React.createElement(
        QueryClientProvider,
        { client: queryClient },
        React.createElement(
          Router,
          { ssrPath: "/" },
          React.createElement(ReadinessPanel),
        ),
      ),
    );

    assert.match(html, /Commercial record/);
    assert.match(html, /Compatibility/);
    assert.match(html, /Direct targets/);
    assert.match(html, /commercialComplete passed/);
    assert.match(html, /technicalValidated blocked/);
    assert.match(html, /Technical mapping is required/);
  });
});