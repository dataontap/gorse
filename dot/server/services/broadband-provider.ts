// Broadband provisioning adapter (Task #230).
//
// This stub mirrors the shape of the OXIO line provisioning adapter so a
// real fiber/cable vendor can be slotted in later. Availability is
// deterministic from a hash of the address fields so the same household
// always gets the same answer between requests, and install state
// transitions are simulated step-by-step.

import crypto from "crypto";
import * as storage from "../storage";

export type BroadbandAvailabilityResult = {
  available: boolean;
  maxDownMbps: number;
  maxUpMbps: number;
  providerRef: string;
};

export type BroadbandProvisionedDevice = {
  model: string;
  macAddress: string;
  serialNumber: string;
  firmwareVersion: string;
};

export interface BroadbandProvider {
  checkAvailability(address: { line1: string; city: string; postalCode: string | null; country: string }): Promise<BroadbandAvailabilityResult>;
  provisionDevice(subscriptionId: number): Promise<BroadbandProvisionedDevice>;
  scheduleInstall(subscriptionId: number, when: Date): Promise<void>;
}

function hashAddress(a: { line1: string; city: string; postalCode: string | null; country: string }): number {
  const key = `${a.line1.toLowerCase().trim()}|${a.city.toLowerCase().trim()}|${a.postalCode ?? ""}|${a.country}`;
  const h = crypto.createHash("sha256").update(key).digest();
  return h.readUInt32BE(0);
}

export class StubBroadbandProvider implements BroadbandProvider {
  async checkAvailability(address: { line1: string; city: string; postalCode: string | null; country: string }) {
    // Task #231: Once admins upload broadband coverage rows, those become
    // the source of truth. Match on (country, postal_code); if a row
    // exists, use its advertised speed caps. If no rows exist at all in
    // the table, fall back to the deterministic stub so the demo still
    // answers "Available" for new addresses without manual setup. If
    // rows exist but no match, the address is not served.
    const country = address.country || "US";
    const postal = (address.postalCode || "").trim();
    if (postal) {
      const match = await storage.getBroadbandCoverageMatch(country, postal);
      if (match) {
        return {
          available: true,
          maxDownMbps: match.maxDownMbps,
          maxUpMbps: match.maxUpMbps,
          providerRef: `area-${match.id}`,
        };
      }
      const total = await storage.countBroadbandCoverageAreas();
      if (total > 0) {
        return { available: false, maxDownMbps: 0, maxUpMbps: 0, providerRef: `area-miss-${postal}` };
      }
    }
    const h = hashAddress(address);
    // Roughly 75% of addresses have coverage. Deterministic per-address.
    const available = h % 4 !== 0;
    return {
      available,
      maxDownMbps: available ? 1000 : 0,
      maxUpMbps: available ? 1000 : 0,
      providerRef: `stub-${h.toString(16)}`,
    };
  }

  async provisionDevice(subscriptionId: number) {
    const seed = crypto
      .createHash("sha256")
      .update(`device-${subscriptionId}`)
      .digest();
    const macBytes = Array.from(seed.slice(0, 6))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join(":")
      .toUpperCase();
    const serial = `OXG1-${seed.slice(6, 10).toString("hex").toUpperCase()}`;
    return {
      model: "OXIO Home Gateway G1",
      macAddress: macBytes,
      serialNumber: serial,
      firmwareVersion: "1.0.0",
    };
  }

  async scheduleInstall(_subscriptionId: number, _when: Date) {
    // No-op for the stub. A real vendor would book an installer here.
  }
}

export const broadbandProvider: BroadbandProvider = new StubBroadbandProvider();
