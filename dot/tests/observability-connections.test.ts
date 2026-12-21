import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { encryptSecret } from "../server/secret-crypto";
import { readBoundedCollectorJson } from "../server/observability-adapters-transport";
import {
  assertPublicCollectorDns,
  createAuthenticatedCollectorFetch,
  createPersistedSecureCollectorConnectionManager,
  isPrivateHostLiteral,
  parseApprovedCollectorReadPlan,
  validateCollectorPreflightAttestation,
} from "../server/observability-connections";

describe("secure observability collector connections", () => {
  it("rejects localhost, private addresses, and mixed DNS answers", async () => {
    assert.equal(isPrivateHostLiteral("localhost"), true);
    assert.equal(isPrivateHostLiteral("127.0.0.1"), true);
    assert.equal(isPrivateHostLiteral("10.2.3.4"), true);
    assert.equal(isPrivateHostLiteral("fd00::1"), true);
    for (const address of ["::ffff:7f00:1", "::ffff:a00:1", "::ffff:c0a8:101", "::ffff:a9fe:1", "::ffff:ac10:1", "::ffff:127.0.0.1", "0:0:0:0:0:ffff:7f00:1", "::1", "64:ff9b::7f00:1", "2002:7f00:1::"]) {
      assert.equal(isPrivateHostLiteral(address), true, address);
      await assert.rejects(assertPublicCollectorDns("collector.example", async () => [{ address }]));
    }
    assert.equal(isPrivateHostLiteral(new URL("https://[::ffff:127.0.0.1]").hostname), true);
    assert.equal(isPrivateHostLiteral("2606:4700:4700::1111"), false);
    await assert.rejects(
      assertPublicCollectorDns("collector.example", async () => [
        { address: "198.51.100.10" }, { address: "10.0.0.9" },
      ]),
    );
  });

  it("permits only typed read plans and does not allow a generic operation", () => {
    assert.equal(parseApprovedCollectorReadPlan({
      kind: "prometheus_range", sourceVersion: "v1", metricId: "availability",
      unit: "percent", windowSeconds: 60, stepSeconds: 60, query: "up", denominatorQuery: "total",
    }).kind, "prometheus_range");
    assert.throws(() => parseApprovedCollectorReadPlan({
      kind: "shell", sourceVersion: "v1", metricId: "availability",
      unit: "percent", windowSeconds: 60,
    }));
    assert.throws(() => parseApprovedCollectorReadPlan({
      kind: "prometheus_range", sourceVersion: "v1", metricId: "availability",
      unit: "percent", windowSeconds: 60, stepSeconds: 60, query: "success",
    }));
  });

  it("requires a complete source-bound read-only preflight attestation, not only HTTP success", () => {
    const expected = {
      contractVersion: "observability-external-collector/v1" as const,
      sourceId: "source-1",
      approvedContractId: "collector-contract-source-1",
      collectorKind: "metrics" as const,
      collectionMethod: "poll",
      readOnly: true as const,
      approvedOperations: ["prometheusRange"] as const,
    };
    assert.doesNotThrow(() => validateCollectorPreflightAttestation({
      ...expected, result: "approved",
    }, expected));
    assert.throws(() => validateCollectorPreflightAttestation({
      ...expected, approvedOperations: ["athenaStart"], result: "approved",
    }, expected));
    assert.throws(() => validateCollectorPreflightAttestation({
      ...expected, readOnly: false, result: "approved",
    }, expected));
  });

  it("uses an encrypted persisted credential only for a fixed endpoint and denies redirects", async () => {
    const encrypted = encryptSecret("credential-never-returned");
    assert.ok(encrypted?.includes(":"));
    const row = {
      id: "connection-1", source_id: "source-1", connection_ref: "secure-collector:source-1",
      organization_id: "org-1", brand_id: "brand-1", environment_scope: "production",
      collector_base_url: "https://collector.example/", encrypted_bearer_credential: encrypted!,
      approved_contract_id: "collector-contract-source-1",
      collector_kind: "metrics",
      operation_paths: { prometheusRange: "/contract/prometheus-range" },
      read_plan: { kind: "prometheus_range", sourceVersion: "v1", metricId: "availability", unit: "percent", windowSeconds: 60, stepSeconds: 60, query: "up", denominatorQuery: "total" },
      analytical_plan: {},
      reachability_mode: "public", gateway_evidence_id: null, gateway_attestation: null,
      config_revision: "rev-1", connection_status: "connected", contract_status: "approved",
      preflight_result: "passed", verified_at: new Date(), verified_by_user_id: "owner-1",
    };
    let auth = "";
    let redirect = "";
    const manager = createPersistedSecureCollectorConnectionManager({
      pool: { async query() { return { rows: [row] }; }, async connect() { throw new Error("not used"); } } as any,
      dnsResolver: async () => [{ address: "198.51.100.10" }],
      fetch: async (_url, init) => {
        auth = new Headers(init.headers).get("Authorization") ?? "";
        redirect = String(init.redirect);
        return new Response("{}", { status: 200 });
      },
    });
    const resolved = await manager.resolveApprovedCollector({ sourceId: "source-1", connectionRef: "secure-collector:source-1" });
    assert.ok(resolved);
    await resolved!.authenticatedFetch("https://collector.example/contract/prometheus-range", { method: "POST" });
    assert.equal(auth, "Bearer credential-never-returned");
    assert.equal(redirect, "error");
    await assert.rejects(resolved!.authenticatedFetch("https://collector.example/not-approved", { method: "POST" }));
  });

  it("caps collector body reads and times out stalled streams before JSON parsing", async () => {
    await assert.rejects(
      readBoundedCollectorJson(new Response(JSON.stringify({ payload: "x".repeat(256) })), { maxBytes: 32 }),
    );
    const stalled = new ReadableStream<Uint8Array>({ start() { /* intentionally never enqueue or close */ } });
    await assert.rejects(readBoundedCollectorJson(new Response(stalled), { timeoutMs: 5 }));
  });

  it("revalidates DNS for every custom-egress request and blocks a rebinding answer", async () => {
    const encrypted = encryptSecret("credential-never-returned")!;
    let resolutions = 0;
    let sent = 0;
    const authenticatedFetch = createAuthenticatedCollectorFetch({
      encryptedBearerCredential: encrypted,
      collectorBaseUrl: "https://collector.example/",
      operationPaths: { prometheusRange: "/contract/prometheus-range" },
      dnsResolver: async () => ++resolutions === 1
        ? [{ address: "198.51.100.20" }]
        : [{ address: "127.0.0.1" }],
      fetch: async () => {
        sent++;
        return new Response("{}");
      },
    });
    await authenticatedFetch("https://collector.example/contract/prometheus-range", { method: "POST" });
    await assert.rejects(authenticatedFetch("https://collector.example/contract/prometheus-range", { method: "POST" }));
    assert.equal(sent, 1);
  });

  it("builds a Kafka callback verifier from only its source's encrypted connection credential", async () => {
    const sourceId = "11111111-1111-4111-8111-111111111111";
    const credential = "source-specific-kafka-test-credential";
    const row = {
      id: "connection-1", source_id: sourceId, connection_ref: "secure-collector:kafka-source",
      organization_id: "org-1", brand_id: "brand-1", environment_scope: "production",
      collector_base_url: "https://collector.example/", encrypted_bearer_credential: encryptSecret(credential)!,
      approved_contract_id: "collector-contract-kafka-source", collector_kind: "kafka",
      operation_paths: {}, read_plan: {}, analytical_plan: {}, reachability_mode: "public",
      gateway_evidence_id: null, gateway_attestation: null, config_revision: "rev-1",
      connection_status: "connected", contract_status: "approved", preflight_result: "passed",
      verified_at: new Date(), verified_by_user_id: "owner-1",
    };
    const now = 1_730_000_000_000;
    const manager = createPersistedSecureCollectorConnectionManager({
      now: () => new Date(now),
      pool: {
        query: async (sql: string) => ({
          rows: sql.includes("FROM observability_collector_connections") ? [row] : [{ id: sourceId }],
        }),
        connect: async () => { throw new Error("not used"); },
      },
    });
    const approved = await manager.resolveApprovedKafkaCollector(sourceId);
    assert.ok(approved);
    const path = `/api/data-sources/${sourceId}/observability/kafka-collector`;
    const body = "{}";
    const timestamp = String(now);
    const nonce = "source-specific-nonce";
    const bodyHash = createHash("sha256").update(body).digest("hex");
    const sign = (secret: string) => createHmac("sha256", secret)
      .update(`POST\n${path}\n${timestamp}\n${nonce}\n${bodyHash}`).digest("hex");
    assert.equal(approved.verifyInboundRequest({ method: "POST", path, body, timestamp, nonce, signature: sign(credential) }), true);
    assert.equal(approved.verifyInboundRequest({ method: "POST", path, body, timestamp, nonce, signature: sign("another-source-credential") }), false);
  });
});