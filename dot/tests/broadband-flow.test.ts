// Home Internet (Broadband) flow — Task #233
//
// This file locks down three contracts that the rest of the broadband code
// silently depends on:
//
//   1. me-home renders byte-for-byte identical for users without a broadband
//      subscription: no extra queries, no Home-Internet card, and no
//      broadband nav entry leak from the subscriber layout. We assert this
//      via static analysis of the React source so the test stays fast and
//      free of any rendering harness while still failing if a future
//      refactor drops the gate.
//
//   2. The install state machine pending → scheduled → shipped → installed
//      → active is exhaustive and append-only, and any other current value
//      (including the terminal `active`) is rejected as an invalid
//      transition. Covers the `INSTALL_NEXT` table + `nextInstallStatus`
//      helper consumed by `POST /me/broadband/subscriptions/:id/advance-install`.
//
//   3. The WiFi password is encrypted at rest with AES-256-GCM, the
//      encrypt/decrypt helpers round-trip, ciphertexts are non-deterministic
//      (fresh IV per call), tampered blobs decrypt to null instead of
//      throwing, AND the public device-config response (used by both
//      GET /me/broadband/devices/:id and PUT /me/broadband/devices/:id/config)
//      never returns the plaintext password by default — callers must opt
//      in explicitly via `?reveal=1`.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

// Set a stub DATABASE_URL before importing the routes module — its
// dependency chain reaches @shared/db which reads the env var at module
// load time. The tests in this file never open a real connection because
// they only exercise the pure helpers exported from the route module.
process.env.DATABASE_URL ||=
  process.env.DATABASE_URL || "postgres://stub:stub@127.0.0.1:5432/stub";
process.env.SESSION_SECRET =
  process.env.SESSION_SECRET || "broadband-test-session-secret";

import {
  INSTALL_NEXT,
  nextInstallStatus,
  encryptWifiPassword,
  decryptWifiPassword,
  serializeDeviceConfig,
} from "../server/routes-broadband";
import { BROADBAND_INSTALL_STATUSES } from "@shared/schema";

// ============================================================================
// 1. me-home gating — static analysis
// ============================================================================

const ME_HOME_SRC = readFileSync(
  resolve(import.meta.dirname, "../client/src/pages/me-home.tsx"),
  "utf8",
);
const SUBSCRIBER_LAYOUT_SRC = readFileSync(
  resolve(import.meta.dirname, "../client/src/components/SubscriberLayout.tsx"),
  "utf8",
);

describe("me-home: zero-cost rendering for users without broadband", () => {
  it("derives `broadbandSubsExist` from the wireless subscriptions list", () => {
    // The page must compute this flag from data already in cache, not from
    // an extra query, so unsubscribed users incur zero additional fetches.
    assert.match(
      ME_HOME_SRC,
      /broadbandSubsExist\s*=\s*allSubs\.some\(\s*\(s\)\s*=>\s*s\.serviceType\s*===\s*"broadband"\s*\)/,
      "broadbandSubsExist must be derived synchronously from the wireless subscriptions list",
    );
  });

  it("gates the broadband subscriptions query on `enabled: broadbandSubsExist`", () => {
    // Without the `enabled` guard, every signed-in user — including those
    // who never opted into Home Internet — would hit
    // /api/v1/me/broadband/subscriptions on every page load. The guard is
    // the contract the backend (and the page-load budget) relies on.
    const queryBlock = ME_HOME_SRC.match(
      /useQuery<BroadbandSummary\[\]>\(\{[\s\S]*?\}\)/,
    );
    assert.ok(queryBlock, "expected a typed broadband subscriptions useQuery call");
    assert.match(
      queryBlock![0],
      /queryKey:\s*\[\s*"\/api\/v1\/me\/broadband\/subscriptions"\s*\]/,
      "broadband useQuery must hit /api/v1/me/broadband/subscriptions",
    );
    assert.match(
      queryBlock![0],
      /enabled:\s*broadbandSubsExist/,
      "broadband useQuery must be enabled only when broadbandSubsExist is true",
    );
  });

  it("renders the Home Internet card only when broadbandSubsExist is true", () => {
    // The card must live inside a `{broadbandSubsExist && (...)}` branch.
    // A future refactor that drops the guard would render the card with
    // an empty list for every user — this test catches that.
    assert.match(
      ME_HOME_SRC,
      /\{broadbandSubsExist\s*&&\s*\(\s*<Card[^>]*data-testid="card-home-internet"/,
      "the card-home-internet block must be wrapped in `{broadbandSubsExist && (` ",
    );
  });

  it("filters wireless rows so broadband subs never feed the active-line card", () => {
    // The "active line" + usage cards are wireless-only; broadband rows
    // must be filtered out before they reach `activeSub`/`usageQuery`.
    assert.match(
      ME_HOME_SRC,
      /allSubs\.filter\(\s*\(s\)\s*=>\s*\(s\.serviceType\s*\?\?\s*"wireless"\)\s*===\s*"wireless"\s*\)/,
      "wireless cards must filter on serviceType === 'wireless'",
    );
  });

  it("does not leak a broadband nav entry into the subscriber layout", () => {
    // The contract for non-opted users is that /me looks identical. Any
    // hard-coded broadband link or "Home Internet" label sneaking into
    // the shared layout would break that for everyone.
    const lower = SUBSCRIBER_LAYOUT_SRC.toLowerCase();
    assert.equal(
      lower.includes("broadband"),
      false,
      "SubscriberLayout must not reference 'broadband'",
    );
    assert.equal(
      lower.includes("home internet"),
      false,
      "SubscriberLayout must not reference 'Home Internet'",
    );
  });
});

// ============================================================================
// 2. Install state machine
// ============================================================================

describe("broadband install state machine", () => {
  it("INSTALL_NEXT covers every status declared in the shared schema", () => {
    // Whenever a new install status is added to the schema, the route's
    // transition table must be updated in lock-step. This test forces
    // that.
    for (const s of BROADBAND_INSTALL_STATUSES) {
      assert.ok(
        s in INSTALL_NEXT,
        `INSTALL_NEXT is missing an entry for declared status '${s}'`,
      );
    }
    assert.equal(
      Object.keys(INSTALL_NEXT).length,
      BROADBAND_INSTALL_STATUSES.length,
      "INSTALL_NEXT has more keys than the shared schema declares",
    );
  });

  it("walks pending → scheduled → shipped → installed → active in order", () => {
    const path: Array<string | null> = [];
    let current: string | null | undefined = "pending";
    while (current) {
      path.push(current);
      current = nextInstallStatus(current as string);
    }
    assert.deepEqual(path, ["pending", "scheduled", "shipped", "installed", "active"]);
  });

  it("returns null (terminal) for the active state — rejects further advance", () => {
    // The route handler turns `null` into HTTP 400 "Install is already
    // complete". Locking `nextInstallStatus("active") === null` here
    // pins down that contract.
    assert.equal(nextInstallStatus("active"), null);
  });

  it("returns undefined (invalid) for unknown statuses", () => {
    // The route handler turns `undefined` into HTTP 400 "Unknown install
    // status". Anything that is not in BROADBAND_INSTALL_STATUSES must
    // be rejected — a partner cannot push the row into a free-text
    // status by passing a custom string.
    for (const bad of ["", "Pending", "PENDING", "shipped ", "delivered", "cancelled", "  ", "active2"]) {
      assert.equal(
        nextInstallStatus(bad),
        undefined,
        `unknown status '${bad}' must not advance`,
      );
    }
  });
});

// ============================================================================
// 3. WiFi password encryption
// ============================================================================

describe("WiFi password encryption", () => {
  it("round-trips a plaintext password through encrypt → decrypt", () => {
    const plaintexts = [
      "p@ssw0rd!",
      "8charsok",
      "a really long passphrase with spaces and 1234567890",
      "unicode-π-✓-✗",
      "x".repeat(64),
    ];
    for (const pt of plaintexts) {
      const blob = encryptWifiPassword(pt);
      assert.equal(decryptWifiPassword(blob), pt);
    }
  });

  it("never embeds the plaintext in the ciphertext blob", () => {
    const pt = "totallySecret123";
    const blob = encryptWifiPassword(pt);
    assert.equal(
      blob.includes(pt),
      false,
      "ciphertext blob must not contain the plaintext",
    );
    // Sanity: the blob is the iv:tag:ciphertext base64 envelope.
    const parts = blob.split(":");
    assert.equal(parts.length, 3, "blob must be `iv:tag:ciphertext`");
    for (const p of parts) {
      assert.match(p, /^[A-Za-z0-9+/=]+$/, "each segment must be base64");
    }
  });

  it("uses a fresh IV per call so two encryptions of the same plaintext differ", () => {
    // Deterministic ciphertexts would let a database snapshot trivially
    // confirm that two households reuse the same WiFi password. The IV
    // must be random per encryption.
    const pt = "samePassword!!";
    const a = encryptWifiPassword(pt);
    const b = encryptWifiPassword(pt);
    assert.notEqual(a, b, "two encryptions of the same plaintext must differ");
    assert.equal(decryptWifiPassword(a), pt);
    assert.equal(decryptWifiPassword(b), pt);
  });

  it("returns null for tampered or malformed ciphertext instead of throwing", () => {
    // The route relies on decrypt being total — a tampered DB row must
    // not 500 the GET handler.
    assert.equal(decryptWifiPassword(null), null);
    assert.equal(decryptWifiPassword(""), null);
    assert.equal(decryptWifiPassword("not-a-blob"), null);
    assert.equal(decryptWifiPassword("aa:bb:cc"), null);

    const good = encryptWifiPassword("legit");
    const [iv, tag, ct] = good.split(":");
    // Flip a bit in the ciphertext segment — GCM auth tag must reject.
    const flipped = ct.replace(/.$/, (c) => (c === "A" ? "B" : "A"));
    assert.equal(decryptWifiPassword(`${iv}:${tag}:${flipped}`), null);
  });
});

// ============================================================================
// 3b. Public API response shape
// ============================================================================

describe("device config response: plaintext WiFi password is hidden by default", () => {
  function fakeConfigRow(plaintextPassword: string) {
    return {
      ssid: "OXIO-Home",
      encryptedWifiPassword: encryptWifiPassword(plaintextPassword),
      guestNetworkEnabled: false,
      parentalControls: null,
      qosProfile: "balanced" as string | null,
      updatedAt: new Date("2026-05-03T00:00:00.000Z"),
    };
  }

  it("returns wifiPassword: null when reveal is not requested", () => {
    const out = serializeDeviceConfig(fakeConfigRow("hunter2!!"));
    assert.equal(out.wifiPassword, null);
  });

  it("never includes the encrypted blob in the response payload", () => {
    // The on-disk encrypted blob is a server-side implementation detail
    // and must never reach the client — even leaking it lets a stolen
    // session replay-attack the gateway by saving the same ciphertext
    // back later.
    const row = fakeConfigRow("hunter2!!");
    const out = serializeDeviceConfig(row);
    assert.equal(
      Object.prototype.hasOwnProperty.call(out, "encryptedWifiPassword"),
      false,
      "response must not expose encryptedWifiPassword",
    );
    // Defensive: serialise to JSON and grep for the encrypted blob too.
    const json = JSON.stringify(out);
    assert.equal(
      json.includes(row.encryptedWifiPassword),
      false,
      "encrypted blob must not appear anywhere in the JSON response",
    );
  });

  it("returns the plaintext only when the caller explicitly opts in via reveal", () => {
    const out = serializeDeviceConfig(fakeConfigRow("hunter2!!"), { reveal: true });
    assert.equal(out.wifiPassword, "hunter2!!");
  });

  it("preserves all other config fields untouched", () => {
    const row = fakeConfigRow("dontcare1");
    const out = serializeDeviceConfig(row);
    assert.equal(out.ssid, "OXIO-Home");
    assert.equal(out.guestNetworkEnabled, false);
    assert.equal(out.parentalControls, null);
    assert.equal(out.qosProfile, "balanced");
    assert.equal(out.updatedAt, row.updatedAt);
  });
});
