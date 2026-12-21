import type { Express, Request } from "express";
import { requireAdmin } from "./middleware/auth";

interface ImeiCheckResult {
  imei: string;
  status: "clean" | "blacklisted" | "unknown";
  make: string;
  model: string;
  compatibility: {
    network: string;
    isCompatible: boolean;
    notes: string;
  }[];
  blacklistReason?: string;
  notes?: string;
  timestamp: string;
}

const imeiDatabase: Record<string, Omit<ImeiCheckResult, "imei" | "timestamp">> = {
  "354410101234567": {
    status: "clean",
    make: "Apple",
    model: "iPhone 13",
    compatibility: [
      { network: "T-Mobile", isCompatible: true, notes: "Fully compatible with 5G" },
      { network: "AT&T", isCompatible: true, notes: "Fully compatible" },
      { network: "Verizon", isCompatible: true, notes: "Fully compatible" }
    ],
    notes: "Excellent condition device"
  },
  "354410101234568": {
    status: "blacklisted",
    make: "Samsung",
    model: "Galaxy S21",
    compatibility: [
      { network: "T-Mobile", isCompatible: false, notes: "Device blacklisted" },
      { network: "AT&T", isCompatible: false, notes: "Device blacklisted" }
    ],
    blacklistReason: "Reported Stolen",
    notes: "Do not activate"
  },
  "354410101234569": {
    status: "clean",
    make: "Google",
    model: "Pixel 6",
    compatibility: [
      { network: "T-Mobile", isCompatible: true, notes: "Fully compatible" },
      { network: "Verizon", isCompatible: false, notes: "CDMA not supported" }
    ],
    notes: "International model"
  }
};

export function registerDeviceIntelligenceRoutes(app: Express) {
  app.post("/api/admin/imei-check", requireAdmin, (req: Request, res) => {
    try {
      const { imei } = req.body;

      if (!imei || typeof imei !== "string" || !/^\d{15}$/.test(imei)) {
        return res.status(400).json({ error: "Valid 15-digit IMEI is required" });
      }

      const result = imeiDatabase[imei];

      if (!result) {
        return res.json({
          imei,
          status: "unknown",
          make: "Unknown",
          model: "Unknown",
          compatibility: [],
          notes: "No information found for this IMEI",
          timestamp: new Date().toISOString()
        });
      }

      res.json({
        imei,
        ...result,
        timestamp: new Date().toISOString()
      });
    } catch (error: any) {
      res.status(500).json({ error: "Failed to check IMEI", message: error.message });
    }
  });
}
