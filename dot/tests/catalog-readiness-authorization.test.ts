import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readFileSync } from "node:fs";
import express from "express";
import type { AddressInfo } from "node:net";

import {
  canonicalCatalogIdSchema,
  isGlobalCatalogAdmin,
  catalogReadinessRouter,
} from "../server/routes-catalog-readiness";

function requestFor(role: string, viewAs?: string) {
  return {
    isAuthenticated: () => true,
    user: { id: `user-${role}`, role },
    session: { viewAsRole: viewAs },
  } as any;
}

describe("catalog readiness route authorization", () => {
  it("recognizes only Owner/Admin as global canonical catalog readers", () => {
    assert.equal(isGlobalCatalogAdmin(requestFor("owner")), true);
    assert.equal(isGlobalCatalogAdmin(requestFor("admin")), true);
    assert.equal(isGlobalCatalogAdmin(requestFor("agent")), false);
    assert.equal(isGlobalCatalogAdmin(requestFor("admin", "agent")), false);
  });

  it("accepts UUID and migrated 32-hex canonical IDs, but not arbitrary strings", () => {
    assert.equal(
      canonicalCatalogIdSchema.safeParse("550e8400-e29b-41d4-a716-446655440000").success,
      true,
    );
    assert.equal(canonicalCatalogIdSchema.safeParse("0123456789abcdef0123456789abcdef").success, true);
    assert.equal(canonicalCatalogIdSchema.safeParse("0123456789abcdef0123456789abcde").success, false);
    assert.equal(canonicalCatalogIdSchema.safeParse("catalog-revision-1").success, false);
    assert.equal(canonicalCatalogIdSchema.safeParse("x'); DROP TABLE catalog;--").success, false);
  });

  it("keeps global catalog routes admin-gated and rejects direct-target health spoofing", () => {
    const routes = readFileSync(new URL("../server/routes-catalog-readiness.ts", import.meta.url), "utf8");
    const executableRoutes = routes.replace(/\/\/.*$/gm, "");
    assert.match(routes, /get\("\/technical-revisions", requireAdmin/);
    assert.match(routes, /get\("\/history", requireAdmin/);
    assert.match(routes, /get\("\/reviews", requireAdmin/);
    assert.match(routes, /post\("\/compatibility-mappings", requireAdmin/);
    assert.match(routes, /post\("\/external-bindings", requireAdmin/);
    assert.match(routes, /delete\("\/external-bindings\/:id", requireAdmin/);
    assert.match(routes, /ensureCatalogBrandScope\(req, query\.brandId \?\? null, res\)/);
    assert.match(routes, /ensureCatalogBrandScope\(req, input\.brandId, res\)/);
    assert.doesNotMatch(executableRoutes, /requiredContractVersion:/);
    assert.doesNotMatch(executableRoutes, /health:\s*z\.object\(/);
  });

  it("rejects unauthorized and spoofed requests through the actual Express router", async () => {
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      const role = req.header("x-test-role");
      (req as any).isAuthenticated = () => !!role;
      (req as any).user = role ? { id: "fixture", role } : undefined;
      (req as any).session = {};
      next();
    });
    app.use("/catalog", catalogReadinessRouter);
    const server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/catalog`;
    try {
      for (const role of [undefined, "subscriber", "agent"]) {
        const response = await fetch(`${baseUrl}/compatibility-mappings`, {
          method: "POST",
          headers: { "Content-Type": "application/json", ...(role ? { "x-test-role": role } : {}) },
          body: "{}",
        });
        assert.ok([401, 403].includes(response.status), `${role ?? "anonymous"} must not mutate mappings`);
      }
      const globalAgentRead = await fetch(`${baseUrl}/readiness`, { headers: { "x-test-role": "agent" } });
      assert.equal(globalAgentRead.status, 403);
      const spoof = await fetch(`${baseUrl}/external-bindings`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-test-role": "owner" },
        body: JSON.stringify({
          technicalRevisionId: "550e8400-e29b-41d4-a716-446655440000",
          brandId: "550e8400-e29b-41d4-a716-446655440001",
          environment: "staging", target: "direct_ocs", externalTemplateId: "contract",
          contractVersion: "v1", reason: "Fixture attempt",
          health: { status: "healthy", checkedAt: new Date().toISOString() },
        }),
      });
      assert.equal(spoof.status, 400, "even an owner cannot supply health evidence");
      const invalidId = await fetch(`${baseUrl}/technical-revisions/not-a-canonical-id`, { headers: { "x-test-role": "owner" } });
      assert.equal(invalidId.status, 400);
      const agentGlobal = await fetch(`${baseUrl}/readiness`, { headers: { "x-test-role": "agent" } });
      assert.equal(agentGlobal.status, 403, "global readiness remains forbidden to unscoped agents");
      for (const query of ["", "?brandId=550e8400-e29b-41d4-a716-446655440001&environment=staging"]) {
        const response = await fetch(`${baseUrl}/readiness${query}`, { headers: { "x-test-role": "owner" } });
        assert.equal(response.status, 200, "owners retain global and explicitly scoped readiness reads");
      }
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  });
});