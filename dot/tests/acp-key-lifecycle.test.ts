import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";

const BASE_URL = process.env.ACP_TEST_BASE_URL || `http://localhost:${process.env.PORT || 5000}`;

let sessionCookie = "";
let createdKeyId: string | null = null;
let createdApiKey: string | null = null;
let sessionPool: {
  query: (text: string, params?: unknown[]) => Promise<{ rows: any[] }>;
  end: () => Promise<void>;
} | null = null;
let serverAvailable = false;
const invitationEmails = new Set<string>();
let invitationPolicyBackups: any[] = [];
let invitationPoliciesTouched = false;

const sensitiveInvitationFields = [
  "email", "token", "inviteId", "userId", "exists", "existing", "created",
  "delivery", "provider", "error", "reason", "pending",
];

async function request(path: string, init: RequestInit = {}) {
  return fetch(`${BASE_URL}${path}`, init);
}

before(async () => {
  try {
    const login = await request("/api/dev/test-login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "demo-owner@oxio.local" }),
    });
    if (!login.ok) return;
    sessionCookie = (login.headers.get("set-cookie") || "").split(";")[0];
    if (!sessionCookie) return;
    ({ sessionPool } = await import("../shared/db"));
    serverAvailable = true;
  } catch {
    // This suite is optional in offline CI; source-level coverage remains in
    // acp-chatgpt-actions.test.ts.
  }
});

after(async () => {
  try {
    if (sessionPool && invitationEmails.size) {
      await sessionPool.query(
        "DELETE FROM invites WHERE lower(btrim(email)) = ANY($1::text[])",
        [[...invitationEmails]],
      ).catch(() => ({ rows: [] }));
    }
    if (sessionCookie && sessionPool && invitationPoliciesTouched) {
      for (const environment of ["staging", "production"]) {
        const previous = invitationPolicyBackups.find((row) => row.environment === environment);
        if (previous) {
          await request(`/api/admin/acp-activation/invitation-policy/${environment}`, {
            method: "PUT",
            headers: { cookie: sessionCookie, "content-type": "application/json" },
            body: JSON.stringify({
              enabled: previous.enabled, organizationId: previous.organization_id, brandId: previous.brand_id,
              expiresInHours: previous.expires_in_hours, perKeyHourlyCap: previous.per_key_hourly_cap,
              perKeyDailyCap: previous.per_key_daily_cap,
            }),
          }).catch(() => undefined);
        } else {
          await sessionPool.query("DELETE FROM acp_invitation_policies WHERE environment = $1", [environment])
            .catch(() => ({ rows: [] }));
        }
      }
    }
    if (createdKeyId && sessionCookie) {
      await request(`/api/admin/acp-keys/${createdKeyId}`, {
        method: "DELETE",
        headers: { cookie: sessionCookie },
      });
    }
  } finally {
    await sessionPool?.end().catch(() => {});
  }
});

describe("ACP key lifecycle against the running application", () => {
  it("issues an 8-character prefix and authenticates only its safe profile Action", async (t) => {
    if (!serverAvailable) return t.skip("development server with test login is unavailable");

    const create = await request("/api/admin/acp-keys", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: sessionCookie },
      body: JSON.stringify({ name: `ACP lifecycle test ${Date.now()}` }),
    });
    assert.equal(create.status, 200);
    const created = await create.json() as { id: string; keyPrefix: string; apiKey: string };
    createdKeyId = created.id;
    createdApiKey = created.apiKey;

    assert.match(created.keyPrefix, /^acp_[a-f0-9]{4}$/);
    assert.equal(createdApiKey.startsWith(created.keyPrefix), true);

    const profileResponse = await request("/api/acp/profiles", {
      headers: { authorization: `Bearer ${createdApiKey}` },
    });
    assert.equal(profileResponse.status, 200);
    const profiles = await profileResponse.json() as { success: boolean };
    assert.equal(profiles.success, true);

    const orderResponse = await request("/api/acp/orders", {
      headers: { authorization: `Bearer ${createdApiKey}` },
    });
    assert.equal(orderResponse.status, 403);
    assert.equal((await orderResponse.json() as { error: string }).error, "insufficient_permissions");
  });

  it("returns Owner-only safe details with current permission-aware setup material", async (t) => {
    if (!serverAvailable || !createdKeyId || !createdApiKey || !sessionPool) {
      return t.skip("key creation prerequisite is unavailable");
    }

    const detailsResponse = await request(`/api/admin/acp-keys/${createdKeyId}/details`, {
      headers: { cookie: sessionCookie },
    });
    assert.equal(detailsResponse.status, 200);
    const details = await detailsResponse.json() as Record<string, any>;
    assert.equal(details.id, createdKeyId);
    assert.equal(details.permissions.includes("profile:read"), true);
    assert.match(details.maskedKey, /^acp_[a-f0-9]{4}•{12}$/);
    assert.match(details.setupGuide, /<YOUR_SAVED_API_KEY>/);
    assert.match(details.setupGuide, /listSimProfiles/);
    assert.equal(details.setupGuide.includes(createdApiKey), false);
    for (const forbidden of ["apiKey", "keyHash", "userId"]) {
      assert.equal(Object.hasOwn(details, forbidden), false, `details must not expose ${forbidden}`);
    }

    await sessionPool.query(
      "UPDATE acp_api_keys SET permissions = $2::jsonb WHERE id = $1",
      [createdKeyId, JSON.stringify(["invite:create"])],
    );
    const updatedResponse = await request(`/api/admin/acp-keys/${createdKeyId}/details`, {
      headers: { cookie: sessionCookie },
    });
    assert.equal(updatedResponse.status, 200);
    const updated = await updatedResponse.json() as Record<string, any>;
    assert.match(updated.setupGuide, /createOxioInvitation/);
    assert.doesNotMatch(updated.setupGuide, /listSimProfiles|activateOxioLine/);

    const anonymous = await request(`/api/admin/acp-keys/${createdKeyId}/details`);
    assert.equal(anonymous.status, 403);

    await sessionPool.query(
      "UPDATE acp_api_keys SET permissions = $2::jsonb WHERE id = $1",
      [createdKeyId, JSON.stringify(["profile:read"])],
    );
  });

  it("isolates invitation permission and returns the same redacted acknowledgement for every account state", async (t) => {
    if (!serverAvailable || !createdKeyId || !createdApiKey || !sessionPool) {
      return t.skip("key creation prerequisite is unavailable");
    }

    const requestInvite = (email: string) => request("/api/acp/invitations", {
      method: "POST",
      headers: {
        authorization: `Bearer ${createdApiKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ email }),
    });

    const unique = `acp-invite-${Date.now()}@example.test`;
    invitationEmails.add(unique);

    for (const permissions of [["*"], ["read"], ["order"], ["line:activate"]]) {
      await sessionPool.query(
        "UPDATE acp_api_keys SET permissions = $2::jsonb WHERE id = $1",
        [createdKeyId, JSON.stringify(permissions)],
      );
      const denied = await requestInvite(unique);
      assert.equal(denied.status, 403, `${permissions[0]} must not imply invitation permission`);
      assert.equal((await denied.json() as { error: string }).error, "insufficient_permissions");
    }

    await sessionPool.query(
      "UPDATE acp_api_keys SET permissions = $2::jsonb WHERE id = $1",
      [createdKeyId, JSON.stringify(["invite:create"])],
    );
    invitationPolicyBackups = (await sessionPool.query(
      `SELECT environment, enabled, organization_id, brand_id, expires_in_hours,
              per_key_hourly_cap, per_key_daily_cap FROM acp_invitation_policies
       WHERE environment IN ('staging', 'production')`,
    )).rows;
    invitationPoliciesTouched = true;

    const activeOrganization = (await sessionPool.query(
      "SELECT id FROM organizations WHERE status = 'active' ORDER BY created_at, id LIMIT 1",
    )).rows[0];
    if (activeOrganization) {
      const scoped = await request("/api/admin/acp-activation/invitation-policy/staging", {
        method: "PUT",
        headers: { cookie: sessionCookie, "content-type": "application/json" },
        body: JSON.stringify({
          enabled: false, organizationId: activeOrganization.id, brandId: null, expiresInHours: 24,
          perKeyHourlyCap: 0, perKeyDailyCap: 0,
        }),
      });
      assert.equal(scoped.status, 200, "organization-scoped invitation policy should save");
    }

    const cleared = await request("/api/admin/acp-activation/invitation-policy/staging", {
      method: "PUT",
      headers: { cookie: sessionCookie, "content-type": "application/json" },
      body: JSON.stringify({
        enabled: false, organizationId: "   ", brandId: "", expiresInHours: 24,
        perKeyHourlyCap: 0, perKeyDailyCap: 0,
      }),
    });
    assert.equal(cleared.status, 200, "blank invitation scopes should clear to null");
    const clearedPolicy = (await sessionPool.query(
      "SELECT organization_id, brand_id FROM acp_invitation_policies WHERE environment = 'staging'",
    )).rows[0];
    assert.equal(clearedPolicy.organization_id, null);
    assert.equal(clearedPolicy.brand_id, null);

    for (const environment of ["staging", "production"]) {
      const policy = await request(`/api/admin/acp-activation/invitation-policy/${environment}`, {
        method: "PUT",
        headers: { cookie: sessionCookie, "content-type": "application/json" },
        body: JSON.stringify({
          enabled: true, organizationId: null, brandId: null, expiresInHours: 24,
          perKeyHourlyCap: 20, perKeyDailyCap: 40,
        }),
      });
      assert.equal(policy.status, 200);
    }
    const firstResponse = await requestInvite(`  ${unique.toUpperCase()}  `);
    assert.ok([200, 202].includes(firstResponse.status));
    const first = await firstResponse.json() as Record<string, unknown>;
    for (const field of sensitiveInvitationFields) {
      assert.equal(Object.hasOwn(first, field), false, `ACP acknowledgement leaked ${field}`);
    }

    const repeatedResponse = await requestInvite(unique);
    assert.ok([200, 202].includes(repeatedResponse.status));
    assert.deepEqual(await repeatedResponse.json(), first, "pending-invite replay must be indistinguishable");

    const existingResponse = await requestInvite("  DEMO-OWNER@OXIO.LOCAL ");
    assert.ok([200, 202].includes(existingResponse.status));
    assert.deepEqual(await existingResponse.json(), first, "existing account must be indistinguishable");

    const normalized = await sessionPool.query(
      "SELECT email, count(*)::int AS count FROM invites WHERE lower(btrim(email)) = $1 GROUP BY email",
      [unique],
    );
    assert.equal(normalized.rows.length, 1);
    assert.equal(normalized.rows[0].email, unique);
    assert.equal(normalized.rows[0].count, 1, "repeat must not mint a second pending invite");

    const adminOutcome = await request(
      `/api/admin/acp-invitations?email=${encodeURIComponent(unique)}`,
      { headers: { cookie: sessionCookie } },
    );
    assert.equal(adminOutcome.status, 200);
    const adminText = JSON.stringify(await adminOutcome.json());
    assert.match(adminText, /sent|failed|throttled/);
    assert.equal(adminText.includes(firstResponse.headers.get("authorization") || "\u0000"), false);
    assert.equal(adminText.includes(createdApiKey), false, "admin outcome must not echo the ACP secret");

    const publicOutcome = await request(
      `/api/admin/acp-invitations?email=${encodeURIComponent(unique)}`,
    );
    assert.ok([401, 403].includes(publicOutcome.status), "delivery outcome must remain admin-only");

    await sessionPool.query(
      "UPDATE acp_api_keys SET permissions = $2::jsonb WHERE id = $1",
      [createdKeyId, JSON.stringify(["profile:read"])],
    );
  });

  it("rejects an expired key and a revoked key", async (t) => {
    if (!serverAvailable || !createdKeyId || !createdApiKey || !sessionPool) {
      return t.skip("key creation prerequisite is unavailable");
    }

    await sessionPool.query(
      "UPDATE acp_api_keys SET expires_at = NOW() - INTERVAL '1 minute' WHERE id = $1",
      [createdKeyId],
    );
    const expired = await request("/api/acp/profiles", {
      headers: { authorization: `Bearer ${createdApiKey}` },
    });
    assert.equal(expired.status, 401);
    assert.equal((await expired.json() as { error: string }).error, "api_key_expired");

    await sessionPool.query(
      "UPDATE acp_api_keys SET expires_at = NULL WHERE id = $1",
      [createdKeyId],
    );
    const revoke = await request(`/api/admin/acp-keys/${createdKeyId}`, {
      method: "DELETE",
      headers: { cookie: sessionCookie },
    });
    assert.equal(revoke.status, 200);
    const revokedKeyId = createdKeyId;
    createdKeyId = null;

    const revoked = await request("/api/acp/profiles", {
      headers: { authorization: `Bearer ${createdApiKey}` },
    });
    assert.equal(revoked.status, 401);
    assert.equal((await revoked.json() as { error: string }).error, "invalid_api_key");

    // The application intentionally preserves revoked rows for attribution,
    // but this synthetic fixture must not accumulate in the shared dev DB.
    await sessionPool.query("DELETE FROM acp_api_keys WHERE id = $1", [revokedKeyId]);
    createdApiKey = null;
  });
});