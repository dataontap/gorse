#!/usr/bin/env tsx

import { randomUUID } from "node:crypto";
import fs from "node:fs";
import type { Server } from "node:http";
import express from "express";
import {
  sanitizeInternalTestMcpOutput,
  setupInternalTestMcpGateway,
} from "../server/mcp-internal-test-gateway";

const toolNames = [
  "search_esim_plans",
  "check_device_compatibility",
  "get_checkout_quote",
  "create_checkout_session",
  "get_order_status",
  "get_esim_status",
  "cancel_order",
  "retry_provisioning",
];

const gatewaySource = fs.readFileSync("server/mcp-internal-test-gateway.ts", "utf8");
const serviceSource = fs.readFileSync("server/internal-test-mcp-service.ts", "utf8");
for (const name of toolNames) {
  if (!gatewaySource.includes(`"${name}"`)) throw new Error(`Missing tool: ${name}`);
}
for (const forbiddenPattern of [
  /card_?number\s*:/i,
  /\bcvv\s*:/i,
  /\bcvc\s*:/i,
  /customerReference\s*:/,
]) {
  if (forbiddenPattern.test(gatewaySource)) {
    throw new Error(`Forbidden input field exposed: ${forbiddenPattern}`);
  }
}
if (serviceSource.includes("INTERNAL_TEST_CHECKOUT_API_URL")) {
  throw new Error("MCP gateway still points at a placeholder checkout backend");
}
if (!gatewaySource.includes("INTERNAL_TEST_MCP_USER_ID")) {
  throw new Error("MCP bearer is not bound to an internal test user");
}
const adversarial = JSON.stringify(sanitizeInternalTestMcpOutput({
  iccidNumber: "8900000000000000001",
  nested: { harmless: "IMEI=123456789012345", card_number: "4242424242424242" },
}));
if (/8900000000000000001|123456789012345|4242424242424242/.test(adversarial)) {
  throw new Error("Adversarial MCP identifiers were not redacted");
}

let localServer: Server | undefined;
let base = process.env.BASE_URL?.replace(/\/+$/, "");
let secret = process.env.INTERNAL_TEST_MCP_BEARER_SECRET;

if (!base || !secret) {
  secret = `task780-self-test-${randomUUID()}`;
  process.env.INTERNAL_TEST_MCP_BEARER_SECRET = secret;
  process.env.INTERNAL_TEST_MCP_USER_ID = "task780-self-test-principal";

  const app = express();
  app.use(express.json({ limit: "64kb" }));
  setupInternalTestMcpGateway(app);
  localServer = await new Promise<Server>((resolve) => {
    const server = app.listen(0, "127.0.0.1", () => resolve(server));
  });
  const address = localServer.address();
  if (!address || typeof address === "string") throw new Error("Self-test MCP server has no port");
  base = `http://127.0.0.1:${address.port}`;
}

const endpoint = `${base}/mcp/internal-test`;
const headers = {
  authorization: `Bearer ${secret}`,
  "content-type": "application/json",
  accept: "application/json, text/event-stream",
};

function rpcBody(id: number, method: string, params: Record<string, unknown>) {
  return JSON.stringify({ jsonrpc: "2.0", id, method, params });
}

try {
  const unauthorized = await fetch(endpoint, {
    method: "POST",
    headers: { "content-type": "application/json", accept: headers.accept },
    body: rpcBody(1, "initialize", {
      protocolVersion: "2025-03-26",
      capabilities: {},
      clientInfo: { name: "task-780-check", version: "1" },
    }),
  });
  if (unauthorized.status !== 401) {
    throw new Error(`Expected unauthenticated 401, got ${unauthorized.status}`);
  }

  const initialized = await fetch(endpoint, {
    method: "POST",
    headers,
    body: rpcBody(2, "initialize", {
      protocolVersion: "2025-03-26",
      capabilities: {},
      clientInfo: { name: "task-780-check", version: "1" },
    }),
  });
  if (!initialized.ok) {
    throw new Error(`Initialize failed: ${initialized.status} ${await initialized.text()}`);
  }
  const sessionId = initialized.headers.get("mcp-session-id");
  if (!sessionId || !/^internal-test-[0-9a-f-]{36}$/i.test(sessionId)) {
    throw new Error("Missing cryptographically random MCP session ID");
  }
  const sessionHeaders = { ...headers, "mcp-session-id": sessionId };

  const ready = await fetch(endpoint, {
    method: "POST",
    headers: sessionHeaders,
    body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
  });
  if (!ready.ok && ready.status !== 202) {
    throw new Error(`Initialized notification failed: ${ready.status}`);
  }

  const listed = await fetch(endpoint, {
    method: "POST",
    headers: sessionHeaders,
    body: rpcBody(3, "tools/list", {}),
  });
  const listText = await listed.text();
  if (!listed.ok) throw new Error(`tools/list failed: ${listed.status} ${listText}`);
  for (const name of toolNames) {
    if (!listText.includes(name)) throw new Error(`Missing tool: ${name}`);
  }
  for (const forbidden of ["card_number", "cvv", "cvc", "customerreference", "imei", "eid"]) {
    if (listText.toLowerCase().includes(`"${forbidden}"`)) {
      throw new Error(`Forbidden input field exposed: ${forbidden}`);
    }
  }

  const compatibility = await fetch(endpoint, {
    method: "POST",
    headers: sessionHeaders,
    body: rpcBody(4, "tools/call", {
      name: "check_device_compatibility",
      arguments: { manufacturer: "Apple", model: "iPhone 15" },
    }),
  });
  const compatibilityText = await compatibility.text();
  if (
    !compatibility.ok ||
    !compatibilityText.includes("manual_confirmation_required") ||
    !compatibilityText.includes("sensitiveIdentifiersIncluded")
  ) {
    throw new Error(
      `Device compatibility tool failed safely: ${compatibility.status} ${compatibilityText.slice(0, 500)}`,
    );
  }

  await fetch(endpoint, {
    method: "DELETE",
    headers: sessionHeaders,
  });
  console.log("INTERNAL TEST MCP live auth, sessions, curated tools, and safe execution passed");
} finally {
  if (localServer) {
    await new Promise<void>((resolve, reject) =>
      localServer!.close((error) => error ? reject(error) : resolve()),
    );
  }
}

process.exit(0);