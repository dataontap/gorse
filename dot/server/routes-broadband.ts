// Home Internet (Broadband) routes — Task #230.
//
// Mounted on the subscriber router under `/me/broadband/*`. All routes are
// behind requireAuth via the parent router. The provisioning vendor is a
// stub (StubBroadbandProvider) so the public surface and DB writes match
// what a real fiber/cable carrier would do; only the side-effects are
// fake.

import { Router } from "express";
import * as storage from "./storage";
import {
  broadbandSubscribePayloadSchema,
  updateBroadbandDeviceConfigSchema,
  insertUserSubscriptionSchema,
} from "@shared/schema";
import { broadbandProvider } from "./services/broadband-provider";
import {
  sendBroadbandInstallEmail,
  type BroadbandInstallStage,
} from "./mailer";
import { z } from "zod";
import crypto from "crypto";

export const broadbandRouter = Router();

function getUserId(req: any): string {
  return (req.user as any)?.id;
}

// Light symmetric encryption for the WiFi password stored at rest. Uses
// AES-256-GCM keyed off SESSION_SECRET (always present at boot) so the
// home gateway plaintext never lives in the row. Produces a single
// `iv:tag:ciphertext` base64 string.
function encryptionKey(): Buffer {
  const seed = process.env.SESSION_SECRET || "broadband-default-key";
  return crypto.createHash("sha256").update(seed).digest();
}

export function encryptWifiPassword(plaintext: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", encryptionKey(), iv);
  const ct = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [iv.toString("base64"), tag.toString("base64"), ct.toString("base64")].join(":");
}

export function decryptWifiPassword(blob: string | null): string | null {
  if (!blob) return null;
  try {
    const [ivB64, tagB64, ctB64] = blob.split(":");
    const decipher = crypto.createDecipheriv(
      "aes-256-gcm",
      encryptionKey(),
      Buffer.from(ivB64, "base64"),
    );
    decipher.setAuthTag(Buffer.from(tagB64, "base64"));
    const pt = Buffer.concat([
      decipher.update(Buffer.from(ctB64, "base64")),
      decipher.final(),
    ]);
    return pt.toString("utf8");
  } catch {
    return null;
  }
}

// ----------------------------------------------------------------------
// GET /me/broadband/plans
// Returns the catalog of plans flagged service_type='broadband'. The
// generic /api/plans endpoint also returns these but a dedicated route
// gives the broadband UI a stable, narrowly-scoped surface and keeps
// non-opted callers from accidentally pulling broadband rows.
// ----------------------------------------------------------------------
broadbandRouter.get("/plans", async (_req, res) => {
  try {
    const all = await storage.getAllPlans();
    const broadbandPlans = (all || []).filter(
      (p: any) => (p.serviceType ?? "wireless") === "broadband",
    );
    res.json(broadbandPlans);
  } catch (err) {
    console.error("[broadband] GET /plans failed", err);
    res.status(500).json({ message: "Failed to load broadband plans" });
  }
});

// ----------------------------------------------------------------------
// Availability check
// POST /me/broadband/availability { addressId }
// Calls the provider stub and persists the latest answer per (user, address).
// ----------------------------------------------------------------------
broadbandRouter.post("/availability", async (req, res) => {
  try {
    const userId = getUserId(req);
    const body = z.object({ addressId: z.number().int().positive() }).parse(req.body);
    const addresses = await storage.getUserAddresses(userId);
    const address = addresses.find((a) => a.id === body.addressId);
    if (!address) return res.status(404).json({ message: "Address not found" });

    const result = await broadbandProvider.checkAvailability({
      line1: address.line1 ?? "",
      city: address.city ?? "",
      postalCode: address.postalCode ?? null,
      country: address.country ?? "US",
    });
    const status = result.available ? "available" : "not_available";
    const check = await storage.recordBroadbandAvailabilityCheck({
      userId,
      addressId: body.addressId,
      status,
      maxDownMbps: result.maxDownMbps,
      maxUpMbps: result.maxUpMbps,
      providerRef: result.providerRef,
    });
    res.status(201).json(check);
  } catch (e: any) {
    if (e?.name === "ZodError") {
      return res.status(400).json({ message: "Invalid payload", details: e.errors });
    }
    res.status(500).json({ message: e.message });
  }
});

// Eligibility: returns { eligible: true, addressId } iff at least one of
// the user's registered addresses has broadband coverage. The endpoint
// lazily runs the provider availability check (and persists the result)
// for any address that has not been checked yet, so a brand-new user
// with a registered address gets a definitive answer in a single call —
// no hidden manual step required. Used by the add-service surface to
// decide whether to render the "Add Home Internet" entry; non-eligible
// users (no addresses, or no addresses with coverage) see no UI.
broadbandRouter.get("/eligibility", async (req, res) => {
  try {
    const userId = getUserId(req);
    const addresses = await storage.getUserAddresses(userId);
    if (addresses.length === 0) return res.json({ eligible: false });
    for (const a of addresses) {
      let latest = await storage.getLatestBroadbandAvailabilityCheck(userId, a.id);
      if (!latest) {
        const result = await broadbandProvider.checkAvailability({
          line1: a.line1 ?? "",
          city: a.city ?? "",
          postalCode: a.postalCode ?? null,
          country: a.country ?? "US",
        });
        latest = await storage.recordBroadbandAvailabilityCheck({
          userId,
          addressId: a.id,
          status: result.available ? "available" : "not_available",
          maxDownMbps: result.maxDownMbps,
          maxUpMbps: result.maxUpMbps,
          providerRef: result.providerRef,
        });
      }
      if (latest && latest.status === "available") {
        return res.json({ eligible: true, addressId: a.id });
      }
    }
    res.json({ eligible: false });
  } catch (e: any) {
    res.status(500).json({ message: e.message });
  }
});

broadbandRouter.get("/availability/:addressId", async (req, res) => {
  try {
    const userId = getUserId(req);
    const addressId = parseInt(req.params.addressId);
    if (!Number.isFinite(addressId)) {
      return res.status(400).json({ message: "Invalid addressId" });
    }
    const latest = await storage.getLatestBroadbandAvailabilityCheck(userId, addressId);
    if (!latest) return res.json(null);
    res.json(latest);
  } catch (e: any) {
    res.status(500).json({ message: e.message });
  }
});

// ----------------------------------------------------------------------
// Subscribe to a broadband plan.
// Creates the wireless-shaped user_subscription with serviceType='broadband'
// AND a broadband_subscriptions row in pending state. A device is
// provisioned and parked offline until the install transitions to
// installed/active.
// ----------------------------------------------------------------------
broadbandRouter.post("/subscribe", async (req, res) => {
  try {
    const userId = getUserId(req);
    const payload = broadbandSubscribePayloadSchema.parse(req.body);

    // Verify availability before allowing a subscription. Defensive — the UI
    // already gates on this.
    const latest = await storage.getLatestBroadbandAvailabilityCheck(userId, payload.addressId);
    if (!latest || latest.status !== "available") {
      return res.status(400).json({
        message: "Broadband is not available at the selected address. Run an availability check first.",
      });
    }

    const {eligiblePlan}=await import("./portal-policy");
    const plan = await eligiblePlan(req,payload.planId);
    if (!plan) return res.status(404).json({ message: "Plan not found" });
    if (plan.serviceType && plan.serviceType !== "broadband") {
      return res
        .status(400)
        .json({ message: "Selected plan is not a broadband plan" });
    }

    // Build user_subscription row using the existing insert schema, then
    // tag it with serviceType=broadband via raw SQL so we don't have to
    // reshape the wireless schema.
    const subData = insertUserSubscriptionSchema.parse({
      userId,
      planId: payload.planId,
      status: "pending",
      autoRenew: true,
      activatedAt: new Date(),
      billingCycleStart: new Date(),
      billingCycleEnd: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
    });
    const sub = await storage.createUserSubscription(subData);
    const { sessionPool } = await import("@shared/db");
    await sessionPool.query(
      `UPDATE user_subscriptions SET service_type = 'broadband' WHERE id = $1`,
      [sub.id],
    );

    const bb = await storage.createBroadbandSubscription({
      subscriptionId: sub.id,
      addressId: payload.addressId,
      contractTermMonths: payload.contractTermMonths,
      installStatus: "pending",
    });

    // Pre-provision a device so the customer immediately has something to
    // configure once the install completes.
    const device = await broadbandProvider.provisionDevice(sub.id);
    await storage.createBroadbandDevice({
      subscriptionId: bb.id,
      model: device.model,
      macAddress: device.macAddress,
      serialNumber: device.serialNumber,
      firmwareVersion: device.firmwareVersion,
      status: "offline",
    });

    res.status(201).json({ subscription: sub, broadband: bb });
  } catch (e: any) {
    if (e?.name === "ZodError") {
      return res.status(400).json({ message: "Invalid payload", details: e.errors });
    }
    res.status(400).json({ message: e.message });
  }
});

// ----------------------------------------------------------------------
// List broadband subscriptions for the current user. The frontend only
// calls this when the wireless subscriptions list already contains a row
// with serviceType=broadband, so non-opted-in users incur zero cost.
// ----------------------------------------------------------------------
broadbandRouter.get("/subscriptions", async (req, res) => {
  try {
    const subs = await storage.getBroadbandSubscriptionsForUser(getUserId(req));
    res.json(subs);
  } catch (e: any) {
    res.status(500).json({ message: e.message });
  }
});

broadbandRouter.get("/subscriptions/:id", async (req, res) => {
  try {
    const userId = getUserId(req);
    const id = parseInt(req.params.id);
    const subs = await storage.getBroadbandSubscriptionsForUser(userId);
    const sub = subs.find((s) => s.id === id);
    if (!sub) return res.status(404).json({ message: "Broadband subscription not found" });
    const device = await storage.getBroadbandDeviceForSubscription(sub.id);
    res.json({ ...sub, device: device ?? null });
  } catch (e: any) {
    res.status(500).json({ message: e.message });
  }
});

// ----------------------------------------------------------------------
// Advance the install state machine.
// pending -> scheduled -> shipped -> installed -> active
// Used by the customer (to confirm an install date) and a future ops tool.
// ----------------------------------------------------------------------
// Install state machine. Exported (alongside `nextInstallStatus`) so the
// transition table can be locked down by automated tests — a regression in
// either direction (a missing transition or an unexpected new edge) flips
// those tests immediately. The table is intentionally append-only at the
// `pending` end; the only terminal state is `active`.
export const INSTALL_NEXT: Record<string, string | null> = {
  pending: "scheduled",
  scheduled: "shipped",
  shipped: "installed",
  installed: "active",
  active: null,
};

// Returns the next install status for `current`, or `null` if `current` is a
// terminal state. Returns `undefined` when `current` is not a recognised
// status — callers should treat that as an invalid transition request.
export function nextInstallStatus(current: string): string | null | undefined {
  if (!(current in INSTALL_NEXT)) return undefined;
  return INSTALL_NEXT[current];
}

// Shape of the `config` object surfaced by GET /devices/:id and PUT
// /devices/:id/config. The plaintext WiFi password is *never* returned by
// default — callers that genuinely need to display it (e.g. the gateway
// config page when the user clicks "show") opt in via `?reveal=1`. The
// default response keeps the field present (typed as `string | null`) so
// existing clients that read `.wifiPassword` keep compiling, but its value
// is always `null` unless the caller explicitly asked to reveal it.
export function serializeDeviceConfig(
  config: {
    ssid: string;
    encryptedWifiPassword: string | null;
    guestNetworkEnabled: boolean | null;
    parentalControls: any;
    qosProfile: string | null;
    updatedAt: Date | null;
  },
  opts: { reveal?: boolean } = {},
) {
  return {
    ssid: config.ssid,
    wifiPassword: opts.reveal
      ? decryptWifiPassword(config.encryptedWifiPassword)
      : null,
    guestNetworkEnabled: config.guestNetworkEnabled,
    parentalControls: config.parentalControls,
    qosProfile: config.qosProfile,
    updatedAt: config.updatedAt,
  };
}

function wantsReveal(req: { query: any }): boolean {
  const v = req.query?.reveal;
  return v === "1" || v === "true";
}

broadbandRouter.post("/subscriptions/:id/advance-install", async (req, res) => {
  try {
    const userId = getUserId(req);
    const id = parseInt(req.params.id);
    const body = z
      .object({ scheduledAt: z.string().datetime().optional() })
      .parse(req.body ?? {});
    const subs = await storage.getBroadbandSubscriptionsForUser(userId);
    const bb = subs.find((s) => s.id === id);
    if (!bb) return res.status(404).json({ message: "Broadband subscription not found" });
    const next = nextInstallStatus(bb.installStatus);
    if (next === undefined) {
      return res.status(400).json({ message: "Unknown install status" });
    }
    if (next === null) {
      return res.status(400).json({ message: "Install is already complete" });
    }
    const patch: any = { installStatus: next };
    if (next === "scheduled" && body.scheduledAt) {
      patch.installScheduledAt = new Date(body.scheduledAt);
    }
    if (next === "installed") {
      patch.installCompletedAt = new Date();
    }
    if (next === "active") {
      // Activate through the shared catalog-gated lifecycle state machine;
      // direct status writes bypass readiness, the activation order, and the
      // subscription event audit trail.
      const currentSubscription = await storage.getUserSubscription(bb.subscriptionId);
      if (!currentSubscription) {
        return res.status(404).json({ message: "Subscription not found" });
      }
      if (currentSubscription.status !== "active") {
        await storage.transitionSubscriptionState(
          bb.subscriptionId,
          "active",
          { userId, role: (req.user as any)?.role || "user" },
          "broadband_activated",
          { broadbandSubscriptionId: bb.id },
        );
      }
      const device = await storage.getBroadbandDeviceForSubscription(bb.id);
      if (device) {
        await storage.updateBroadbandDevice(device.id, {
          status: "online",
          lastSeenAt: new Date(),
        });
      }
    }
    const updated = await storage.updateBroadbandSubscription(bb.id, patch);

    // Fire-and-forget install milestone email. We never block the install
    // state machine on email delivery — the mailer logs failures itself
    // and falls back to dry-run if no provider is configured.
    void (async () => {
      try {
        const user = await storage.getUser(userId);
        if (!user?.email) return;
        const device = await storage.getBroadbandDeviceForSubscription(bb.id);
        await sendBroadbandInstallEmail({
          to: user.email,
          recipientName: user.firstName || user.name || null,
          stage: next as BroadbandInstallStage,
          planName: bb.planName,
          subscriptionId: bb.id,
          deviceId: device?.id ?? null,
          scheduledAt:
            next === "scheduled"
              ? patch.installScheduledAt ?? bb.installScheduledAt ?? null
              : null,
        });
      } catch (err) {
        console.error("[broadband] install milestone email failed", err);
      }
    })();

    res.json(updated);
  } catch (e: any) {
    res.status(400).json({ message: e.message });
  }
});

// ----------------------------------------------------------------------
// Device + WiFi configuration
// ----------------------------------------------------------------------
async function getDeviceForUser(userId: string, deviceId: string) {
  const device = await storage.getBroadbandDevice(deviceId);
  if (!device) return null;
  const bb = await storage.getBroadbandSubscriptionsForUser(userId);
  const owned = bb.find((s) => s.id === device.subscriptionId);
  if (!owned) return null;
  return device;
}

broadbandRouter.get("/devices/:id", async (req, res) => {
  try {
    const device = await getDeviceForUser(getUserId(req), req.params.id);
    if (!device) return res.status(404).json({ message: "Device not found" });
    const config = await storage.getBroadbandDeviceConfig(device.id);
    res.json({
      device,
      config: config
        ? serializeDeviceConfig(config, { reveal: wantsReveal(req) })
        : null,
    });
  } catch (e: any) {
    res.status(500).json({ message: e.message });
  }
});

broadbandRouter.put("/devices/:id/config", async (req, res) => {
  try {
    const device = await getDeviceForUser(getUserId(req), req.params.id);
    if (!device) return res.status(404).json({ message: "Device not found" });
    const patch = updateBroadbandDeviceConfigSchema.parse(req.body);
    const dbPatch: any = {};
    if (patch.ssid !== undefined) dbPatch.ssid = patch.ssid;
    if (patch.wifiPassword !== undefined) {
      dbPatch.encryptedWifiPassword = encryptWifiPassword(patch.wifiPassword);
    }
    if (patch.guestNetworkEnabled !== undefined) {
      dbPatch.guestNetworkEnabled = patch.guestNetworkEnabled;
    }
    if (patch.parentalControls !== undefined) {
      dbPatch.parentalControls = patch.parentalControls;
    }
    if (patch.qosProfile !== undefined) dbPatch.qosProfile = patch.qosProfile;
    const config = await storage.upsertBroadbandDeviceConfig(device.id, dbPatch);
    res.json(serializeDeviceConfig(config, { reveal: wantsReveal(req) }));
  } catch (e: any) {
    if (e?.name === "ZodError") {
      return res.status(400).json({ message: "Invalid payload", details: e.errors });
    }
    res.status(400).json({ message: e.message });
  }
});

broadbandRouter.put("/devices/:id/low-power", async (req, res) => {
  try {
    const device = await getDeviceForUser(getUserId(req), req.params.id);
    if (!device) return res.status(404).json({ message: "Device not found" });
    const body = z.object({ enabled: z.boolean() }).parse(req.body);
    const updated = await storage.updateBroadbandDevice(device.id, {
      lowPowerMode: body.enabled,
      status: body.enabled ? "low_power" : "online",
    });
    res.json(updated);
  } catch (e: any) {
    res.status(400).json({ message: e.message });
  }
});
