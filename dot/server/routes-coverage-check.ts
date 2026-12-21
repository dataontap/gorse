import type { Express, Request } from "express";
import { requireAdmin } from "./middleware/auth";

const zipToCity: Record<string, { city: string; state: string }> = {
  "10001": { city: "New York", state: "NY" },
  "10002": { city: "New York", state: "NY" },
  "10003": { city: "New York", state: "NY" },
  "10010": { city: "New York", state: "NY" },
  "10011": { city: "New York", state: "NY" },
  "10012": { city: "New York", state: "NY" },
  "10013": { city: "New York", state: "NY" },
  "10014": { city: "New York", state: "NY" },
  "10016": { city: "New York", state: "NY" },
  "10019": { city: "New York", state: "NY" },
  "10022": { city: "New York", state: "NY" },
  "10036": { city: "New York", state: "NY" },
  "20001": { city: "Washington", state: "DC" },
  "20002": { city: "Washington", state: "DC" },
  "20003": { city: "Washington", state: "DC" },
  "30301": { city: "Atlanta", state: "GA" },
  "30302": { city: "Atlanta", state: "GA" },
  "33101": { city: "Miami", state: "FL" },
  "33102": { city: "Miami", state: "FL" },
  "33109": { city: "Miami Beach", state: "FL" },
  "60601": { city: "Chicago", state: "IL" },
  "60602": { city: "Chicago", state: "IL" },
  "60603": { city: "Chicago", state: "IL" },
  "77001": { city: "Houston", state: "TX" },
  "77002": { city: "Houston", state: "TX" },
  "75201": { city: "Dallas", state: "TX" },
  "75202": { city: "Dallas", state: "TX" },
  "85001": { city: "Phoenix", state: "AZ" },
  "85002": { city: "Phoenix", state: "AZ" },
  "90001": { city: "Los Angeles", state: "CA" },
  "90002": { city: "Los Angeles", state: "CA" },
  "90003": { city: "Los Angeles", state: "CA" },
  "90210": { city: "Beverly Hills", state: "CA" },
  "90211": { city: "Beverly Hills", state: "CA" },
  "94102": { city: "San Francisco", state: "CA" },
  "94103": { city: "San Francisco", state: "CA" },
  "94104": { city: "San Francisco", state: "CA" },
  "95101": { city: "San Jose", state: "CA" },
  "95102": { city: "San Jose", state: "CA" },
  "02101": { city: "Boston", state: "MA" },
  "02102": { city: "Boston", state: "MA" },
  "19101": { city: "Philadelphia", state: "PA" },
  "19102": { city: "Philadelphia", state: "PA" },
  "98101": { city: "Seattle", state: "WA" },
  "98102": { city: "Seattle", state: "WA" },
  "80201": { city: "Denver", state: "CO" },
  "80202": { city: "Denver", state: "CO" },
  "37201": { city: "Nashville", state: "TN" },
  "97201": { city: "Portland", state: "OR" },
  "48201": { city: "Detroit", state: "MI" },
  "55401": { city: "Minneapolis", state: "MN" },
};

const coverageMap = new Map<string, { status: string; score: number; carrier: string }>([
  ["100", { status: "excellent", score: 98, carrier: "T-Mobile" }],
  ["200", { status: "excellent", score: 95, carrier: "T-Mobile" }],
  ["303", { status: "good", score: 82, carrier: "AT&T" }],
  ["331", { status: "excellent", score: 96, carrier: "Verizon" }],
  ["606", { status: "excellent", score: 97, carrier: "T-Mobile" }],
  ["770", { status: "good", score: 85, carrier: "AT&T" }],
  ["752", { status: "good", score: 80, carrier: "Verizon" }],
  ["850", { status: "fair", score: 68, carrier: "T-Mobile" }],
  ["900", { status: "excellent", score: 94, carrier: "Verizon" }],
  ["902", { status: "excellent", score: 93, carrier: "AT&T" }],
  ["941", { status: "excellent", score: 96, carrier: "T-Mobile" }],
  ["951", { status: "good", score: 84, carrier: "Verizon" }],
  ["021", { status: "excellent", score: 95, carrier: "Verizon" }],
  ["191", { status: "good", score: 88, carrier: "AT&T" }],
  ["981", { status: "excellent", score: 92, carrier: "T-Mobile" }],
  ["802", { status: "good", score: 79, carrier: "Verizon" }],
  ["372", { status: "good", score: 83, carrier: "AT&T" }],
  ["972", { status: "fair", score: 65, carrier: "T-Mobile" }],
  ["482", { status: "fair", score: 62, carrier: "AT&T" }],
  ["554", { status: "good", score: 81, carrier: "Verizon" }],
  ["300", { status: "limited", score: 45, carrier: "T-Mobile" }],
  ["500", { status: "limited", score: 40, carrier: "AT&T" }],
  ["590", { status: "no_coverage", score: 10, carrier: "None" }],
  ["999", { status: "no_coverage", score: 5, carrier: "None" }],
]);

const phoneInventory = new Map<string, { available: number; numbers: string[] }>([
  ["10001", { available: 15, numbers: ["(212) 555-0101", "(212) 555-0102", "(212) 555-0103", "(212) 555-0104", "(212) 555-0105", "(212) 555-0106", "(212) 555-0107", "(212) 555-0108", "(212) 555-0109", "(212) 555-0110", "(212) 555-0111", "(212) 555-0112", "(212) 555-0113", "(212) 555-0114", "(212) 555-0115"] }],
  ["10002", { available: 8, numbers: ["(212) 555-0201", "(212) 555-0202", "(212) 555-0203", "(212) 555-0204", "(212) 555-0205", "(212) 555-0206", "(212) 555-0207", "(212) 555-0208"] }],
  ["10003", { available: 0, numbers: [] }],
  ["20001", { available: 12, numbers: ["(202) 555-0101", "(202) 555-0102", "(202) 555-0103", "(202) 555-0104", "(202) 555-0105", "(202) 555-0106", "(202) 555-0107", "(202) 555-0108", "(202) 555-0109", "(202) 555-0110", "(202) 555-0111", "(202) 555-0112"] }],
  ["20002", { available: 0, numbers: [] }],
  ["30301", { available: 5, numbers: ["(404) 555-0101", "(404) 555-0102", "(404) 555-0103", "(404) 555-0104", "(404) 555-0105"] }],
  ["33101", { available: 20, numbers: ["(305) 555-0101", "(305) 555-0102", "(305) 555-0103", "(305) 555-0104", "(305) 555-0105", "(305) 555-0106", "(305) 555-0107", "(305) 555-0108", "(305) 555-0109", "(305) 555-0110", "(305) 555-0111", "(305) 555-0112", "(305) 555-0113", "(305) 555-0114", "(305) 555-0115", "(305) 555-0116", "(305) 555-0117", "(305) 555-0118", "(305) 555-0119", "(305) 555-0120"] }],
  ["33102", { available: 3, numbers: ["(305) 555-0201", "(305) 555-0202", "(305) 555-0203"] }],
  ["60601", { available: 10, numbers: ["(312) 555-0101", "(312) 555-0102", "(312) 555-0103", "(312) 555-0104", "(312) 555-0105", "(312) 555-0106", "(312) 555-0107", "(312) 555-0108", "(312) 555-0109", "(312) 555-0110"] }],
  ["60602", { available: 0, numbers: [] }],
  ["77001", { available: 7, numbers: ["(713) 555-0101", "(713) 555-0102", "(713) 555-0103", "(713) 555-0104", "(713) 555-0105", "(713) 555-0106", "(713) 555-0107"] }],
  ["75201", { available: 4, numbers: ["(214) 555-0101", "(214) 555-0102", "(214) 555-0103", "(214) 555-0104"] }],
  ["85001", { available: 0, numbers: [] }],
  ["85002", { available: 6, numbers: ["(602) 555-0101", "(602) 555-0102", "(602) 555-0103", "(602) 555-0104", "(602) 555-0105", "(602) 555-0106"] }],
  ["90001", { available: 18, numbers: ["(213) 555-0101", "(213) 555-0102", "(213) 555-0103", "(213) 555-0104", "(213) 555-0105", "(213) 555-0106", "(213) 555-0107", "(213) 555-0108", "(213) 555-0109", "(213) 555-0110", "(213) 555-0111", "(213) 555-0112", "(213) 555-0113", "(213) 555-0114", "(213) 555-0115", "(213) 555-0116", "(213) 555-0117", "(213) 555-0118"] }],
  ["90002", { available: 0, numbers: [] }],
  ["90210", { available: 2, numbers: ["(310) 555-0101", "(310) 555-0102"] }],
  ["94102", { available: 11, numbers: ["(415) 555-0101", "(415) 555-0102", "(415) 555-0103", "(415) 555-0104", "(415) 555-0105", "(415) 555-0106", "(415) 555-0107", "(415) 555-0108", "(415) 555-0109", "(415) 555-0110", "(415) 555-0111"] }],
  ["94103", { available: 0, numbers: [] }],
  ["95101", { available: 9, numbers: ["(408) 555-0101", "(408) 555-0102", "(408) 555-0103", "(408) 555-0104", "(408) 555-0105", "(408) 555-0106", "(408) 555-0107", "(408) 555-0108", "(408) 555-0109"] }],
  ["02101", { available: 6, numbers: ["(617) 555-0101", "(617) 555-0102", "(617) 555-0103", "(617) 555-0104", "(617) 555-0105", "(617) 555-0106"] }],
  ["19101", { available: 0, numbers: [] }],
  ["19102", { available: 4, numbers: ["(215) 555-0101", "(215) 555-0102", "(215) 555-0103", "(215) 555-0104"] }],
  ["98101", { available: 14, numbers: ["(206) 555-0101", "(206) 555-0102", "(206) 555-0103", "(206) 555-0104", "(206) 555-0105", "(206) 555-0106", "(206) 555-0107", "(206) 555-0108", "(206) 555-0109", "(206) 555-0110", "(206) 555-0111", "(206) 555-0112", "(206) 555-0113", "(206) 555-0114"] }],
  ["80201", { available: 0, numbers: [] }],
  ["80202", { available: 3, numbers: ["(303) 555-0101", "(303) 555-0102", "(303) 555-0103"] }],
  ["37201", { available: 5, numbers: ["(615) 555-0101", "(615) 555-0102", "(615) 555-0103", "(615) 555-0104", "(615) 555-0105"] }],
  ["97201", { available: 7, numbers: ["(503) 555-0101", "(503) 555-0102", "(503) 555-0103", "(503) 555-0104", "(503) 555-0105", "(503) 555-0106", "(503) 555-0107"] }],
  ["48201", { available: 0, numbers: [] }],
  ["55401", { available: 8, numbers: ["(612) 555-0101", "(612) 555-0102", "(612) 555-0103", "(612) 555-0104", "(612) 555-0105", "(612) 555-0106", "(612) 555-0107", "(612) 555-0108"] }],
]);

interface CoverageCheck {
  id: number;
  zipCode: string;
  city: string;
  state: string;
  coverageStatus: "excellent" | "good" | "fair" | "limited" | "no_coverage";
  coverageScore: number;
  availableNumbers: number;
  nearbyResults: Array<{ zipCode: string; city: string; availableNumbers: number; distance: number }>;
  sourceType: "manual_entry" | "device_shared";
  deviceType: string;
  os: string;
  browser: string;
  connectionType: string;
  isp: string;
  timestamp: string;
}

const coverageChecks: CoverageCheck[] = [];
let nextCheckId = 1;

function parseUserAgent(ua: string): { deviceType: string; os: string; browser: string } {
  let deviceType = "Desktop";
  let os = "Unknown";
  let browser = "Unknown";

  if (/iPad/i.test(ua)) {
    deviceType = "Tablet";
  } else if (/Mobile|Android.*Mobile|iPhone/i.test(ua)) {
    deviceType = "Mobile";
  } else if (/Android/i.test(ua)) {
    deviceType = "Tablet";
  }

  if (/Windows NT 10/i.test(ua)) os = "Windows 10";
  else if (/Windows NT 11/i.test(ua)) os = "Windows 11";
  else if (/Windows/i.test(ua)) os = "Windows";
  else if (/Mac OS X/i.test(ua)) os = "macOS";
  else if (/iPhone|iPad/i.test(ua)) os = "iOS";
  else if (/Android/i.test(ua)) os = "Android";
  else if (/Linux/i.test(ua)) os = "Linux";

  if (/Edg\//i.test(ua)) browser = "Edge";
  else if (/Chrome\//i.test(ua)) browser = "Chrome";
  else if (/Firefox\//i.test(ua)) browser = "Firefox";
  else if (/Safari\//i.test(ua) && !/Chrome/i.test(ua)) browser = "Safari";
  else if (/Opera|OPR\//i.test(ua)) browser = "Opera";

  return { deviceType, os, browser };
}

function getCityState(zipCode: string): { city: string; state: string } {
  return zipToCity[zipCode] || { city: "Unknown", state: "Unknown" };
}

export function registerCoverageCheckRoutes(app: Express) {
  app.post("/api/admin/coverage-check", requireAdmin, (req: Request, res) => {
    try {
      const { zipCode, sourceType, deviceInfo } = req.body;

      if (!zipCode || typeof zipCode !== "string" || !/^\d{5}$/.test(zipCode)) {
        return res.status(400).json({ error: "Valid 5-digit zip code is required" });
      }

      if (!sourceType || !["manual_entry", "device_shared"].includes(sourceType)) {
        return res.status(400).json({ error: "sourceType must be 'manual_entry' or 'device_shared'" });
      }

      const prefix = zipCode.substring(0, 3);
      const coverage = coverageMap.get(prefix) || { status: "fair", score: 50, carrier: "Unknown" };
      const inventory = phoneInventory.get(zipCode) || { available: 0, numbers: [] };
      const { city, state } = getCityState(zipCode);

      const nearbyResults: Array<{ zipCode: string; city: string; availableNumbers: number; distance: number }> = [];
      if (inventory.available === 0) {
        for (let delta = 1; delta <= 10; delta++) {
          for (const sign of [1, -1]) {
            const nearbyZip = String(parseInt(zipCode, 10) + sign * delta).padStart(5, "0");
            const nearbyInv = phoneInventory.get(nearbyZip);
            if (nearbyInv && nearbyInv.available > 0) {
              const nearbyLoc = getCityState(nearbyZip);
              nearbyResults.push({
                zipCode: nearbyZip,
                city: nearbyLoc.city,
                availableNumbers: nearbyInv.available,
                distance: delta,
              });
            }
          }
        }
      }

      const ua = req.get("user-agent") || "";
      const parsed = parseUserAgent(ua);
      const finalDeviceType = deviceInfo?.deviceType || parsed.deviceType;
      const finalOs = deviceInfo?.os || parsed.os;
      const finalBrowser = deviceInfo?.browser || parsed.browser;
      const finalConnectionType = deviceInfo?.connectionType || "Broadband";
      const finalIsp = deviceInfo?.isp || "Unknown";

      const check: CoverageCheck = {
        id: nextCheckId++,
        zipCode,
        city,
        state,
        coverageStatus: coverage.status as CoverageCheck["coverageStatus"],
        coverageScore: coverage.score,
        availableNumbers: inventory.available,
        nearbyResults,
        sourceType,
        deviceType: finalDeviceType,
        os: finalOs,
        browser: finalBrowser,
        connectionType: finalConnectionType,
        isp: finalIsp,
        timestamp: new Date().toISOString(),
      };

      coverageChecks.push(check);

      res.json({
        coverageStatus: check.coverageStatus,
        coverageScore: check.coverageScore,
        availableNumbers: check.availableNumbers,
        numbers: inventory.numbers.slice(0, 5),
        nearbyResults: check.nearbyResults,
        city: check.city,
        state: check.state,
        zipCode: check.zipCode,
        deviceInfo: {
          deviceType: check.deviceType,
          os: check.os,
          browser: check.browser,
          connectionType: check.connectionType,
          isp: check.isp,
        },
        sourceType: check.sourceType,
      });
    } catch (error: any) {
      res.status(500).json({ error: "Failed to check coverage", message: error.message });
    }
  });

  app.get("/api/admin/coverage-checks", requireAdmin, (_req: Request, res) => {
    try {
      const sorted = [...coverageChecks].sort((a, b) => b.id - a.id);
      res.json(sorted);
    } catch (error: any) {
      res.status(500).json({ error: "Failed to fetch coverage checks", message: error.message });
    }
  });

  app.get("/api/admin/coverage-checks/analytics", requireAdmin, (_req: Request, res) => {
    try {
      const total = coverageChecks.length;

      const bySourceType: Record<string, number> = {};
      const byDeviceType: Record<string, number> = {};
      const byOs: Record<string, number> = {};
      const byConnectionType: Record<string, number> = {};
      const byIsp: Record<string, number> = {};
      const byCoverageQuality: Record<string, number> = {};
      const zipCodeCounts: Record<string, number> = {};
      let totalScore = 0;

      for (const check of coverageChecks) {
        bySourceType[check.sourceType] = (bySourceType[check.sourceType] || 0) + 1;
        byDeviceType[check.deviceType] = (byDeviceType[check.deviceType] || 0) + 1;
        byOs[check.os] = (byOs[check.os] || 0) + 1;
        byConnectionType[check.connectionType] = (byConnectionType[check.connectionType] || 0) + 1;
        byIsp[check.isp] = (byIsp[check.isp] || 0) + 1;
        byCoverageQuality[check.coverageStatus] = (byCoverageQuality[check.coverageStatus] || 0) + 1;
        zipCodeCounts[check.zipCode] = (zipCodeCounts[check.zipCode] || 0) + 1;
        totalScore += check.coverageScore;
      }

      const topZipCodes = Object.entries(zipCodeCounts)
        .sort(([, a], [, b]) => b - a)
        .slice(0, 10)
        .map(([zipCode, count]) => ({
          zipCode,
          city: getCityState(zipCode).city,
          state: getCityState(zipCode).state,
          count,
        }));

      res.json({
        totalChecks: total,
        bySourceType,
        byDeviceType,
        byOs,
        byConnectionType,
        byIsp,
        coverageQualityDistribution: byCoverageQuality,
        averageCoverageScore: total > 0 ? Math.round((totalScore / total) * 100) / 100 : 0,
        topSearchedZipCodes: topZipCodes,
      });
    } catch (error: any) {
      res.status(500).json({ error: "Failed to fetch analytics", message: error.message });
    }
  });
}
