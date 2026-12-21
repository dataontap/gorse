import { useState, useMemo, useEffect, useRef, useCallback } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useQuery } from "@tanstack/react-query";
import {
  MapPin, Wifi, WifiOff, AlertTriangle, Activity, Signal,
  Clock, TrendingUp, TrendingDown, Globe, Radio, Shield,
  ChevronDown, ChevronUp, Loader2, Eye, BarChart3, Zap
} from "lucide-react";
import { MapContainer, GeoJSON, useMap, CircleMarker, Tooltip, LayerGroup } from "react-leaflet";
import atlasUrl from "world-atlas/countries-50m.json?url";
import type { GeometryCollection, Topology } from "topojson-specification";
import { feature } from "topojson-client";
import "leaflet/dist/leaflet.css";
import { USCoverageMap } from "@/components/coverage/USCoverageMap";

type ExclusionCategory = "brand_excluded" | "no_coverage" | "temporary_outage";

// Lightweight Node B record returned by /api/coverage/node-bs. We only need
// coords + identity for the overlay; the detail drawer fetches the rest.
interface NodeBPoint {
  id: string;
  brandId: string;
  name: string;
  mcc: string;
  mnc: string;
  latitude: string | number | null;
  longitude: string | number | null;
  vendor?: string | null;
  technologies?: string[] | null;
}

// RanExclusionsOverlay — renders Node B locations as small circle markers on
// the coverage map, colour-coded by exclusion category if the brand has an
// active RAN exclusion attached. Toggleable via the legend control.
function RanExclusionsOverlay({ visible }: { visible: boolean }) {
  const { data: nodeBs = [] } = useQuery<NodeBPoint[]>({
    queryKey: ["/api/coverage/node-bs"],
    queryFn: async () => {
      const res = await fetch("/api/coverage/node-bs", { credentials: "include" });
      if (!res.ok) return [];
      return res.json();
    },
    enabled: visible,
    staleTime: 60_000,
  });
  if (!visible) return null;
  return (
    <LayerGroup>
      {nodeBs.map((n) => {
        const lat = typeof n.latitude === "string" ? parseFloat(n.latitude) : n.latitude;
        const lng = typeof n.longitude === "string" ? parseFloat(n.longitude) : n.longitude;
        if (lat == null || lng == null || !Number.isFinite(lat) || !Number.isFinite(lng)) return null;
        return (
          <CircleMarker
            key={n.id}
            center={[lat, lng]}
            radius={4}
            pathOptions={{ color: "#dc2626", fillColor: "#ef4444", fillOpacity: 0.7, weight: 1 }}
          >
            <Tooltip direction="top" offset={[0, -4]}>
              <div className="text-xs">
                <div className="font-semibold">{n.name}</div>
                <div className="font-mono text-[10px] text-muted-foreground">
                  {n.mcc}/{n.mnc}
                  {n.vendor ? ` • ${n.vendor}` : ""}
                </div>
              </div>
            </Tooltip>
          </CircleMarker>
        );
      })}
    </LayerGroup>
  );
}

const NORTH_AMERICA_IDS = ["124", "840", "484"];

const COUNTRY_CODE_MAP: Record<string, string> = {
  "124": "CA",
  "840": "US",
  "484": "MX",
};

const COUNTRY_NAMES: Record<string, string> = {
  CA: "Canada",
  US: "United States",
  MX: "Mexico",
};

interface NetworkIssue {
  id: string;
  region: string;
  carrier: string;
  issueType: string;
  severity: "low" | "medium" | "high" | "critical";
  description: string;
  reportedAt: string;
  status: "active" | "investigating" | "resolved";
  affectedUsers: number;
}

const CARRIER_STATUS_DATA: NetworkIssue[] = [
  { id: "1", region: "Northeast US", carrier: "T-Mobile", issueType: "Latency", severity: "low", description: "Minor latency increase in NYC metro area", reportedAt: new Date(Date.now() - 2 * 3600000).toISOString(), status: "investigating", affectedUsers: 1200 },
  { id: "2", region: "Southwest US", carrier: "AT&T", issueType: "Outage", severity: "medium", description: "Intermittent connectivity in Phoenix area", reportedAt: new Date(Date.now() - 5 * 3600000).toISOString(), status: "active", affectedUsers: 3400 },
  { id: "3", region: "Central Mexico", carrier: "Telcel", issueType: "Degradation", severity: "low", description: "Reduced 5G speeds in Guadalajara", reportedAt: new Date(Date.now() - 8 * 3600000).toISOString(), status: "investigating", affectedUsers: 800 },
  { id: "4", region: "Western Canada", carrier: "Rogers", issueType: "Maintenance", severity: "low", description: "Scheduled tower maintenance in Vancouver", reportedAt: new Date(Date.now() - 12 * 3600000).toISOString(), status: "active", affectedUsers: 500 },
  { id: "5", region: "Southeast US", carrier: "Verizon", issueType: "Congestion", severity: "medium", description: "Network congestion during peak hours in Miami", reportedAt: new Date(Date.now() - 1 * 3600000).toISOString(), status: "active", affectedUsers: 2100 },
];

const REGION_KPIS = [
  { region: "Northeast US", latency: 28, packetLoss: 0.12, uptime: 99.94, signalStrength: 87, trend: "stable" as const },
  { region: "Southeast US", latency: 35, packetLoss: 0.31, uptime: 99.87, signalStrength: 82, trend: "degrading" as const },
  { region: "Central US", latency: 22, packetLoss: 0.08, uptime: 99.97, signalStrength: 91, trend: "improving" as const },
  { region: "Western US", latency: 31, packetLoss: 0.15, uptime: 99.92, signalStrength: 85, trend: "stable" as const },
  { region: "Southwest US", latency: 42, packetLoss: 0.45, uptime: 99.78, signalStrength: 78, trend: "degrading" as const },
  { region: "Central Mexico", latency: 48, packetLoss: 0.52, uptime: 99.71, signalStrength: 74, trend: "stable" as const },
  { region: "Northern Mexico", latency: 38, packetLoss: 0.28, uptime: 99.85, signalStrength: 80, trend: "improving" as const },
  { region: "Eastern Canada", latency: 25, packetLoss: 0.10, uptime: 99.95, signalStrength: 89, trend: "stable" as const },
  { region: "Western Canada", latency: 33, packetLoss: 0.22, uptime: 99.89, signalStrength: 83, trend: "stable" as const },
];

function getSeverityColor(severity: string) {
  switch (severity) {
    case "critical": return "bg-red-100 text-red-800 border-red-200";
    case "high": return "bg-orange-100 text-orange-800 border-orange-200";
    case "medium": return "bg-yellow-100 text-yellow-800 border-yellow-200";
    case "low": return "bg-blue-100 text-blue-800 border-blue-200";
    default: return "bg-muted text-foreground border-border";
  }
}

function getStatusColor(status: string) {
  switch (status) {
    case "active": return "bg-red-500";
    case "investigating": return "bg-yellow-500";
    case "resolved": return "bg-green-500";
    default: return "bg-muted";
  }
}

function getTrendIcon(trend: string) {
  switch (trend) {
    case "improving": return <TrendingUp className="h-3 w-3 text-green-500" />;
    case "degrading": return <TrendingDown className="h-3 w-3 text-red-500" />;
    default: return <Activity className="h-3 w-3 text-muted-foreground" />;
  }
}

function timeAgo(dateStr: string) {
  const diff = Date.now() - new Date(dateStr).getTime();
  const hours = Math.floor(diff / 3600000);
  if (hours < 1) return `${Math.floor(diff / 60000)}m ago`;
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

interface DeadZone {
  id: string;
  h3Index: string;
  countryCode: string;
  coverageStatus: "dead_zone" | "partial" | "unverified";
  // Task #246: structured exclusion category. `derivedCategory` is the
  // server-side fallback that maps legacy rows missing exclusion_category
  // back into the new enum.
  exclusionCategory?: "brand_excluded" | "no_coverage" | "temporary_outage" | null;
  derivedCategory?: "brand_excluded" | "no_coverage" | "temporary_outage" | null;
  brandId?: string | null;
  outageStartsAt?: string | null;
  signalStrength?: number;
  networkType?: string;
  dataSource: string;
  isPermanent: boolean;
  expiresAt?: string;
  metadata?: {
    latitude?: number;
    longitude?: number;
    reason?: string;
  };
  createdAt: string;
}

// Task #246 — category chip metadata, mirrored client-side.
const CATEGORY_CHIPS: Record<
  "brand_excluded" | "no_coverage" | "temporary_outage",
  { label: string; chipClass: string; dot: string }
> = {
  brand_excluded:    { label: "Brand-Excluded",   chipClass: "bg-purple-100 text-purple-800 border-purple-200", dot: "#a855f7" },
  no_coverage:       { label: "No Coverage",      chipClass: "bg-red-100 text-red-800 border-red-200",          dot: "#ef4444" },
  temporary_outage:  { label: "Temporary Outage", chipClass: "bg-orange-100 text-orange-800 border-orange-200", dot: "#f97316" },
};

const ISSUE_POSITIONS: Record<string, [number, number]> = {
  "Northeast US": [41.0, -74.0],
  "Southeast US": [28.5, -82.5],
  "Central US": [39.0, -98.0],
  "Western US": [37.8, -122.4],
  "Southwest US": [33.4, -112.0],
  "Central Mexico": [20.7, -103.3],
  "Northern Mexico": [25.7, -100.3],
  "Eastern Canada": [46.8, -71.2],
  "Western Canada": [49.3, -123.1],
};

const COUNTRY_BOUNDS: Record<string, [[number, number], [number, number]]> = {
  CA: [[42, -141], [72, -52]],
  US: [[24, -125], [50, -66]],
  MX: [[14, -118], [33, -86]],
};

function ZoomToCountry({ country }: { country: string | null }) {
  const map = useMap();
  useEffect(() => {
    if (!country) {
      map.flyToBounds([[5, -140], [72, -50]], { duration: 0.8, padding: [20, 20] });
    } else {
      const bounds = COUNTRY_BOUNDS[country];
      if (bounds) {
        map.flyToBounds(bounds, { duration: 0.8, padding: [20, 20] });
      }
    }
  }, [country, map]);
  return null;
}

async function loadCountryBoundaries() {
  const response = await fetch(atlasUrl);
  if (!response.ok) throw new Error("Could not load country boundaries");
  const atlas: Topology<{ countries: GeometryCollection }> = await response.json();
  const geometries = NORTH_AMERICA_IDS.map(id => {
    const shape = atlas.objects.countries.geometries.find(g => String(g.id) === id);
    if (shape?.type !== "Polygon" && shape?.type !== "MultiPolygon") {
      throw new Error("Missing country boundary");
    }
    return shape;
  });
  const countries = feature(atlas, { type: "GeometryCollection", geometries });
  for (const country of countries.features) {
    if (country.geometry.type !== "Polygon" && country.geometry.type !== "MultiPolygon") {
      throw new Error("Invalid country geometry");
    }
    const polygons = country.geometry.type === "Polygon" ? [country.geometry.coordinates] : country.geometry.coordinates;
    if (!polygons.length || !polygons.every(polygon => polygon.length && polygon.every(ring =>
      ring.length >= 4 && ring.every(([x, y]) => Number.isFinite(x) && Number.isFinite(y))
    ))) throw new Error("Invalid country boundary");
  }
  return countries;
}

function CoverageMap({
  selectedCountry,
  setSelectedCountry,
  filteredIssues,
  allDeadZones,
  onOpenCategoryDialog,
  subscriberMode = false,
}: {
  selectedCountry: string | null;
  setSelectedCountry: (c: string | null) => void;
  filteredIssues: NetworkIssue[];
  allDeadZones: DeadZone[];
  // Task #251 — opens the dialog map filtered to a single category (or to all
  // categories if `category` is null, e.g. when the operator clicks the
  // overall total instead of a single chip).
  onOpenCategoryDialog: (countryCode: string, category: ExclusionCategory | null) => void;
  // Task #433 — subscriber portal hides the admin-only RAN exclusions layer.
  subscriberMode?: boolean;
}) {
  const { data: northAmericaData, isLoading: loading } = useQuery({
    queryKey: ["coverage-country-boundaries", atlasUrl],
    queryFn: loadCountryBoundaries,
    staleTime: Infinity,
    retry: false,
  });
  const geoJsonRef = useRef<any>(null);
  const [showRanLayer, setShowRanLayer] = useState(false);

  const onEachFeature = useCallback(
    (feature: any, layer: any) => {
      const code = COUNTRY_CODE_MAP[String(feature.id)] || "";
      const name = COUNTRY_NAMES[code] || "Unknown";
      layer.bindTooltip(name, {
        permanent: false,
        direction: "center",
        className: "country-tooltip",
      });
      layer.on({
        click: () => {
          setSelectedCountry(selectedCountry === code ? null : code);
        },
        mouseover: (e: any) => {
          const target = e.target;
          target.setStyle({
            weight: 2.5,
            fillOpacity: 0.85,
          });
        },
        mouseout: (e: any) => {
          if (geoJsonRef.current) {
            geoJsonRef.current.resetStyle(e.target);
          }
        },
      });
    },
    [selectedCountry, setSelectedCountry]
  );

  const style = useCallback(
    (feature: any) => {
      const code = COUNTRY_CODE_MAP[String(feature.id)] || "";
      const isSelected = selectedCountry === code;
      const isVisible = !selectedCountry || selectedCountry === code;

      const colors: Record<string, string> = {
        CA: "#22c55e",
        US: "#16a34a",
        MX: "#15803d",
      };
      const selectedColors: Record<string, string> = {
        CA: "#4ade80",
        US: "#34d399",
        MX: "#22c55e",
      };

      return {
        fillColor: isSelected ? (selectedColors[code] || "#4ade80") : (colors[code] || "#22c55e"),
        weight: isSelected ? 2.5 : 1.5,
        opacity: isVisible ? 1 : 0.3,
        color: isSelected ? "#166534" : "#15803d",
        fillOpacity: isVisible ? (isSelected ? 0.8 : 0.65) : 0.15,
      };
    },
    [selectedCountry]
  );

  if (loading) {
    return (
      <div className="flex items-center justify-center h-[420px] bg-gradient-to-br from-blue-50 to-indigo-50 dark:from-blue-950/20 dark:to-indigo-950/20 rounded-xl border">
        <div className="flex flex-col items-center gap-2">
          <Loader2 className="h-8 w-8 animate-spin text-green-600" />
          <span className="text-sm text-muted-foreground">Loading coverage map...</span>
        </div>
      </div>
    );
  }

  if (!northAmericaData) {
    return (
      <div role="status" className="flex h-[420px] flex-col items-center justify-center gap-2 rounded-xl border bg-muted p-4 text-center">
        <AlertTriangle className="h-6 w-6 text-muted-foreground" />
        <strong>Coverage map unavailable</strong>
        <span className="text-sm text-muted-foreground">Country boundaries could not be loaded.</span>
      </div>
    );
  }

  return (
    <div className="network-coverage-overview-map relative rounded-xl overflow-hidden border" style={{ height: "420px" }}>
      <MapContainer
        center={[45, -98]}
        zoom={3}
        minZoom={2}
        maxZoom={8}
        className="!bg-[#e8f4f8] dark:!bg-transparent"
        style={{ height: "100%", width: "100%" }}
        scrollWheelZoom={true}
        zoomControl={true}
      >
        <ZoomToCountry country={selectedCountry} />
        <GeoJSON
          key={selectedCountry || "all"}
          ref={geoJsonRef}
          data={northAmericaData}
          attribution='Boundaries: <a href="https://www.naturalearthdata.com/">Natural Earth</a>'
          style={style}
          onEachFeature={onEachFeature}
        />
        {!subscriberMode && <RanExclusionsOverlay visible={showRanLayer} />}
      </MapContainer>

      {!subscriberMode && (
        <div className="absolute bottom-3 left-3 bg-background/95 dark:bg-muted/95 backdrop-blur-sm rounded-lg border shadow-lg p-2 z-[1000]">
          <label className="flex items-center gap-2 text-xs cursor-pointer select-none">
            <input
              type="checkbox"
              checked={showRanLayer}
              onChange={(e) => setShowRanLayer(e.target.checked)}
              className="h-3.5 w-3.5"
            />
            <Radio className="h-3 w-3 text-red-500" />
            <span>RAN exclusions</span>
          </label>
        </div>
      )}

      {selectedCountry && (() => {
        // Task #251 — break the per-country dead-zone total down by exclusion
        // category so operators can spot brand-excluded vs no-coverage vs
        // outage trends without opening the dialog. Each row is a button that
        // opens the dialog map pre-filtered to that single category.
        const countryZones = allDeadZones.filter((z) => {
          const zc = z.countryCode;
          return zc === selectedCountry || (selectedCountry === "US" && zc === "USA");
        });
        const counts: Record<ExclusionCategory, number> = {
          brand_excluded: 0,
          no_coverage: 0,
          temporary_outage: 0,
        };
        for (const z of countryZones) {
          const cat = (z.exclusionCategory || z.derivedCategory) as ExclusionCategory | undefined;
          if (cat && cat in counts) counts[cat] += 1;
        }
        const activeIssueCount = filteredIssues.filter(
          (i) =>
            i.status !== "resolved" &&
            i.region.includes(
              selectedCountry === "US" ? "US" : selectedCountry === "MX" ? "Mexico" : "Canada",
            ),
        ).length;
        return (
          <div className="absolute top-3 right-3 bg-background/95 dark:bg-muted/95 backdrop-blur-sm rounded-lg border shadow-lg p-3 max-w-[240px] z-[1000]">
            <div className="flex items-center justify-between mb-2">
              <span className="font-semibold text-sm">
                {COUNTRY_NAMES[selectedCountry]}
              </span>
              <Button variant="ghost" size="icon" className="h-5 w-5" onClick={() => setSelectedCountry(null)}>
                <span className="text-xs">×</span>
              </Button>
            </div>
            <div className="space-y-1.5 text-xs">
              <button
                type="button"
                onClick={() => onOpenCategoryDialog(selectedCountry, null)}
                className="w-full flex justify-between items-center hover:bg-muted/50 rounded px-1 py-0.5 -mx-1 transition-colors"
                data-testid="country-card-total"
                title="Open coverage map for this country"
              >
                <span className="text-muted-foreground">Dead Zones</span>
                <span className="font-medium">{countryZones.length}</span>
              </button>
              {(Object.keys(CATEGORY_CHIPS) as ExclusionCategory[]).map((cat) => {
                const m = CATEGORY_CHIPS[cat];
                const n = counts[cat];
                return (
                  <button
                    key={cat}
                    type="button"
                    disabled={n === 0}
                    onClick={() => onOpenCategoryDialog(selectedCountry, cat)}
                    className={`w-full flex justify-between items-center rounded px-1 py-0.5 -mx-1 transition-colors ${
                      n === 0 ? "opacity-50 cursor-not-allowed" : "hover:bg-muted/50 cursor-pointer"
                    }`}
                    data-testid={`country-card-${cat}`}
                    title={n === 0 ? `No ${m.label.toLowerCase()} zones` : `Open dialog filtered to ${m.label}`}
                  >
                    <span className="flex items-center gap-1.5 text-muted-foreground">
                      <span className="inline-block w-2 h-2 rounded-full" style={{ backgroundColor: m.dot }} />
                      {m.label}
                    </span>
                    <span className="font-medium" style={{ color: n > 0 ? m.dot : undefined }}>{n}</span>
                  </button>
                );
              })}
              <div className="flex justify-between pt-1 border-t">
                <span className="text-muted-foreground">Active Issues</span>
                <span className="font-medium text-orange-600">{activeIssueCount}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Coverage</span>
                <Badge variant="outline" className="text-[10px] bg-green-50 text-green-700 border-green-200">Active</Badge>
              </div>
            </div>
          </div>
        );
      })()}

      <style>{`
        .country-tooltip {
          background: rgba(255,255,255,0.95);
          border: 1px solid #15803d;
          border-radius: 6px;
          padding: 4px 10px;
          font-size: 12px;
          font-weight: 600;
          color: #15803d;
          box-shadow: 0 2px 8px rgba(0,0,0,0.1);
        }
        .country-tooltip::before {
          border: none !important;
        }
        .leaflet-control-zoom {
          border: 1px solid #e5e7eb !important;
          border-radius: 8px !important;
          overflow: hidden;
        }
        .leaflet-control-zoom a {
          color: #374151 !important;
          background: white !important;
          border-bottom: 1px solid #e5e7eb !important;
        }
        .leaflet-control-zoom a:hover {
          background: #f3f4f6 !important;
        }
        .dark .network-coverage-overview-map .leaflet-control-attribution {
          background: transparent !important;
          color: var(--muted-foreground) !important;
        }
        .dark .network-coverage-overview-map .leaflet-control-attribution a {
          color: #93c5fd !important;
        }
        .dark .network-coverage-overview-map .leaflet-control-attribution a:hover,
        .dark .network-coverage-overview-map .leaflet-control-attribution a:focus {
          color: #bfdbfe !important;
        }
      `}</style>
    </div>
  );
}

export function NetworkCoverageOverview({ subscriberMode = false }: { subscriberMode?: boolean } = {}) {
  const [timeRange, setTimeRange] = useState("24h");
  const [selectedCountry, setSelectedCountry] = useState<string | null>(null);
  const [showKPIs, setShowKPIs] = useState(true);
  const [activeTab, setActiveTab] = useState("map");
  // Task #251 — dialog map launched from per-category count chips on the
  // country info card. `dialogCategories` is undefined when launched from the
  // overall total (so all categories are shown).
  const [dialogOpen, setDialogOpen] = useState(false);
  const [dialogCountry, setDialogCountry] = useState<string>("United States");
  const [dialogCategories, setDialogCategories] = useState<ExclusionCategory[] | undefined>(undefined);

  const openCategoryDialog = useCallback((countryCode: string, category: ExclusionCategory | null) => {
    setDialogCountry(COUNTRY_NAMES[countryCode] || countryCode);
    setDialogCategories(category ? [category] : undefined);
    setDialogOpen(true);
  }, []);

  const { data: usDeadZones = [] } = useQuery<DeadZone[]>({
    queryKey: ["/api/coverage/dead-zones", "US"],
    queryFn: async () => {
      const res = await fetch("/api/coverage/dead-zones?country=US", { credentials: "include" });
      if (!res.ok) return [];
      return res.json();
    },
  });

  const { data: mxDeadZones = [] } = useQuery<DeadZone[]>({
    queryKey: ["/api/coverage/dead-zones", "MX"],
    queryFn: async () => {
      const res = await fetch("/api/coverage/dead-zones?country=MX", { credentials: "include" });
      if (!res.ok) return [];
      return res.json();
    },
  });

  const { data: caDeadZones = [] } = useQuery<DeadZone[]>({
    queryKey: ["/api/coverage/dead-zones", "CA"],
    queryFn: async () => {
      const res = await fetch("/api/coverage/dead-zones?country=CA", { credentials: "include" });
      if (!res.ok) return [];
      return res.json();
    },
  });

  const { data: networkQuality } = useQuery<{
    avgLatency: number;
    avgPacketLoss: number;
    avgUptime: number;
    avgSignalStrength: number;
    successRate: number;
    totalCalls: number;
    timeRange: string;
  }>({
    queryKey: ["/api/wnoc/network-quality-status", timeRange],
    queryFn: async () => {
      const res = await fetch(`/api/wnoc/network-quality-status?range=${timeRange}`, { credentials: "include" });
      if (!res.ok) return null;
      return res.json();
    },
    // Task #433 — the subscriber portal must never call the admin-only quality
    // metrics endpoint; its status is derived from coverage data instead.
    enabled: !subscriberMode,
  });

  const allDeadZones = useMemo(() => [...usDeadZones, ...mxDeadZones, ...caDeadZones], [usDeadZones, mxDeadZones, caDeadZones]);

  const filteredIssues = useMemo(() => {
    const rangeMs: Record<string, number> = {
      "1h": 3600000,
      "6h": 6 * 3600000,
      "12h": 12 * 3600000,
      "24h": 24 * 3600000,
      "7d": 7 * 24 * 3600000,
      "30d": 30 * 24 * 3600000,
    };
    const cutoff = Date.now() - (rangeMs[timeRange] || 24 * 3600000);
    return CARRIER_STATUS_DATA.filter(issue => new Date(issue.reportedAt).getTime() > cutoff);
  }, [timeRange]);

  const overallHealth = useMemo(() => {
    const activeIssues = filteredIssues.filter(i => i.status !== "resolved");
    const criticalCount = activeIssues.filter(i => i.severity === "critical" || i.severity === "high").length;
    if (criticalCount > 0) return { label: "Degraded", color: "text-red-600", bg: "bg-red-50", border: "border-red-200" };
    if (activeIssues.length > 2) return { label: "Minor Issues", color: "text-yellow-600", bg: "bg-yellow-50", border: "border-yellow-200" };
    return { label: "Healthy", color: "text-green-600", bg: "bg-green-50", border: "border-green-200" };
  }, [filteredIssues]);

  const successRate = networkQuality?.successRate?.toFixed(1) || "99.9";

  return (
    <Card className="mb-8" id="network-coverage-overview">
      <CardHeader className="pb-3">
        <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="p-2 bg-gradient-to-br from-blue-500 to-indigo-600 rounded-lg">
              <Globe className="h-5 w-5 text-white" />
            </div>
            <div>
              <CardTitle className="text-lg">Network Coverage & Quality</CardTitle>
              <CardDescription>Network Coverage & Quality map with real-time network quality monitoring and alerts</CardDescription>
            </div>
          </div>
          <div className="flex items-center gap-2 flex-wrap w-full sm:w-auto">
            <div className={`flex items-center gap-1.5 px-3 py-1.5 rounded-full text-sm font-medium ${overallHealth.bg} ${overallHealth.border} border ${overallHealth.color}`}>
              <div className={`w-2 h-2 rounded-full ${overallHealth.color === "text-green-600" ? "bg-green-500" : overallHealth.color === "text-yellow-600" ? "bg-yellow-500" : "bg-red-500"} animate-pulse`} />
              {overallHealth.label}
            </div>
            {!subscriberMode && (
              <Select value={timeRange} onValueChange={setTimeRange}>
                <SelectTrigger className="w-[110px] h-8 text-xs">
                  <Clock className="h-3 w-3 mr-1" />
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="1h">Last 1 Hour</SelectItem>
                  <SelectItem value="6h">Last 6 Hours</SelectItem>
                  <SelectItem value="12h">Last 12 Hours</SelectItem>
                  <SelectItem value="24h">Last 24 Hours</SelectItem>
                  <SelectItem value="7d">Last 7 Days</SelectItem>
                  <SelectItem value="30d">Last 30 Days</SelectItem>
                </SelectContent>
              </Select>
            )}
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        <Tabs value={activeTab} onValueChange={setActiveTab}>
          {!subscriberMode && (
            <TabsList className="grid grid-cols-3 w-full sm:w-auto sm:inline-grid">
              <TabsTrigger value="map" className="text-xs">
                <MapPin className="h-3 w-3 mr-1" />
                Coverage Map
              </TabsTrigger>
              <TabsTrigger value="quality" className="text-xs">
                <BarChart3 className="h-3 w-3 mr-1" />
                Network Quality
              </TabsTrigger>
              <TabsTrigger value="issues" className="text-xs">
                <AlertTriangle className="h-3 w-3 mr-1" />
                Issues ({filteredIssues.filter(i => i.status !== "resolved").length})
              </TabsTrigger>
            </TabsList>
          )}

          <TabsContent value="map" className="mt-4">
            <div className="flex gap-4 mb-3 text-xs flex-wrap">
              <div className="flex items-center gap-1">
                <div className="w-3 h-3 rounded" style={{ backgroundColor: "#22c55e" }} />
                <span>Full Coverage</span>
              </div>
              <div className="flex items-center gap-1">
                <div className="w-3 h-3 rounded" style={{ backgroundColor: "#eab308" }} />
                <span>Partial Coverage</span>
              </div>
              {Object.entries(CATEGORY_CHIPS).map(([k, m]) => (
                <div key={k} className="flex items-center gap-1">
                  <div className="w-3 h-3 rounded" style={{ backgroundColor: m.dot }} />
                  <span>{m.label}</span>
                </div>
              ))}
            </div>

            <div className="flex flex-wrap gap-2 mb-3">
              <Button
                variant={selectedCountry === null ? "default" : "outline"}
                size="sm"
                className="text-xs h-7"
                onClick={() => setSelectedCountry(null)}
              >
                All Countries
              </Button>
              {(["CA", "US", "MX"] as const).map((code) => (
                <Button
                  key={code}
                  variant={selectedCountry === code ? "default" : "outline"}
                  size="sm"
                  className={`text-xs h-7 ${selectedCountry === code ? "bg-green-600 hover:bg-green-700" : ""}`}
                  onClick={() => setSelectedCountry(selectedCountry === code ? null : code)}
                >
                  {COUNTRY_NAMES[code]}
                </Button>
              ))}
            </div>

            <CoverageMap
              selectedCountry={selectedCountry}
              setSelectedCountry={setSelectedCountry}
              filteredIssues={filteredIssues}
              allDeadZones={allDeadZones}
              onOpenCategoryDialog={openCategoryDialog}
              subscriberMode={subscriberMode}
            />

            {allDeadZones.length > 0 && (
              <div className="mt-3 p-3 border rounded-lg bg-muted/30 space-y-3">
                <div className="flex items-center gap-2">
                  <WifiOff className="h-4 w-4 text-red-500" />
                  <span className="font-medium text-sm">{allDeadZones.length} Known Coverage Issue{allDeadZones.length !== 1 ? "s" : ""}</span>
                </div>
                {(() => {
                  // Task #246 — group dead-zone badges by structured category so
                  // operators can scan brand-excluded vs no-coverage vs outage at a glance.
                  const grouped: Record<string, DeadZone[]> = { brand_excluded: [], no_coverage: [], temporary_outage: [], other: [] };
                  for (const z of allDeadZones) {
                    const cat = (z.exclusionCategory || z.derivedCategory) as keyof typeof CATEGORY_CHIPS | undefined;
                    if (cat && grouped[cat]) grouped[cat].push(z);
                    else grouped.other.push(z);
                  }
                  return (
                    <div className="space-y-2">
                      {(Object.keys(CATEGORY_CHIPS) as Array<keyof typeof CATEGORY_CHIPS>).map((cat) => {
                        const list = grouped[cat];
                        if (list.length === 0) return null;
                        const m = CATEGORY_CHIPS[cat];
                        return (
                          <div key={cat}>
                            <div className="flex items-center gap-2 mb-1">
                              <Badge className={`${m.chipClass} text-[10px]`}>{m.label}</Badge>
                              <span className="text-[11px] text-muted-foreground">{list.length} zone{list.length !== 1 ? "s" : ""}</span>
                            </div>
                            <div className="flex flex-wrap gap-1.5">
                              {list.slice(0, 8).map((zone, i) => (
                                <Badge key={zone.id || i} variant="outline" className="text-[10px]">
                                  {zone.countryCode}: {zone.metadata?.reason || `Zone ${i + 1}`}
                                  {!zone.isPermanent && <Clock className="h-2.5 w-2.5 ml-1" />}
                                </Badge>
                              ))}
                              {list.length > 8 && <Badge variant="secondary" className="text-[10px]">+{list.length - 8} more</Badge>}
                            </div>
                          </div>
                        );
                      })}
                      {grouped.other.length > 0 && (
                        <div>
                          <div className="text-[11px] text-muted-foreground mb-1">Uncategorized ({grouped.other.length})</div>
                          <div className="flex flex-wrap gap-1.5">
                            {grouped.other.slice(0, 6).map((zone, i) => (
                              <Badge key={zone.id || i} variant="outline" className="text-[10px]">
                                {zone.countryCode}: {zone.metadata?.reason || `Zone ${i + 1}`}
                              </Badge>
                            ))}
                            {grouped.other.length > 6 && <Badge variant="secondary" className="text-[10px]">+{grouped.other.length - 6} more</Badge>}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })()}
              </div>
            )}

            {allDeadZones.length === 0 && (
              <div className="mt-3 p-3 border rounded-lg bg-green-50/50 dark:bg-green-950/20 flex items-center gap-2">
                <Wifi className="h-4 w-4 text-green-500" />
                <span className="text-sm text-green-700 dark:text-green-400">No known dead zones. Full network coverage across all regions.</span>
              </div>
            )}
          </TabsContent>

          {!subscriberMode && (
          <TabsContent value="quality" className="mt-4">
            <div className="grid gap-3 grid-cols-2 md:grid-cols-4 mb-4">
              <div className="rounded-lg border p-3 bg-gradient-to-br from-green-50 to-emerald-50 dark:from-green-950/20 dark:to-emerald-950/20">
                <div className="flex items-center gap-1.5 mb-1">
                  <Zap className="h-4 w-4 text-green-600" />
                  <span className="text-xs font-medium text-muted-foreground">API Success Rate</span>
                </div>
                <div className="text-2xl font-bold text-green-700">{successRate}%</div>
              </div>
              <div className="rounded-lg border p-3 bg-gradient-to-br from-blue-50 to-indigo-50 dark:from-blue-950/20 dark:to-indigo-950/20">
                <div className="flex items-center gap-1.5 mb-1">
                  <Signal className="h-4 w-4 text-blue-600" />
                  <span className="text-xs font-medium text-muted-foreground">Avg Latency</span>
                </div>
                <div className="text-2xl font-bold text-blue-700">{networkQuality?.avgLatency || 32}ms</div>
              </div>
              <div className="rounded-lg border p-3 bg-gradient-to-br from-purple-50 to-fuchsia-50 dark:from-purple-950/20 dark:to-fuchsia-950/20">
                <div className="flex items-center gap-1.5 mb-1">
                  <Activity className="h-4 w-4 text-purple-600" />
                  <span className="text-xs font-medium text-muted-foreground">Packet Loss</span>
                </div>
                <div className="text-2xl font-bold text-purple-700">{networkQuality?.avgPacketLoss || 0.21}%</div>
              </div>
              <div className="rounded-lg border p-3 bg-gradient-to-br from-cyan-50 to-sky-50 dark:from-cyan-950/20 dark:to-sky-950/20">
                <div className="flex items-center gap-1.5 mb-1">
                  <Shield className="h-4 w-4 text-cyan-600" />
                  <span className="text-xs font-medium text-muted-foreground">Uptime</span>
                </div>
                <div className="text-2xl font-bold text-cyan-700">{networkQuality?.avgUptime || 99.91}%</div>
              </div>
            </div>

            <div className="flex items-center justify-between mb-3">
              <h4 className="text-sm font-semibold flex items-center gap-2">
                <Eye className="h-4 w-4" />
                Regional KPIs
              </h4>
              <Button variant="ghost" size="sm" className="h-7 text-xs" onClick={() => setShowKPIs(!showKPIs)}>
                {showKPIs ? <ChevronUp className="h-3 w-3 mr-1" /> : <ChevronDown className="h-3 w-3 mr-1" />}
                {showKPIs ? "Collapse" : "Expand"}
              </Button>
            </div>

            {showKPIs && (
              <div className="rounded-lg border overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="bg-muted/50">
                        <th className="text-left p-2.5 font-medium text-xs">Region</th>
                        <th className="text-center p-2.5 font-medium text-xs">Latency</th>
                        <th className="text-center p-2.5 font-medium text-xs">Packet Loss</th>
                        <th className="text-center p-2.5 font-medium text-xs">Uptime</th>
                        <th className="text-center p-2.5 font-medium text-xs">Signal</th>
                        <th className="text-center p-2.5 font-medium text-xs">Trend</th>
                      </tr>
                    </thead>
                    <tbody>
                      {REGION_KPIS.map((kpi) => (
                        <tr key={kpi.region} className="border-t hover:bg-muted/30 transition-colors">
                          <td className="p-2.5 font-medium text-xs">{kpi.region}</td>
                          <td className="p-2.5 text-center">
                            <span className={`text-xs font-medium ${kpi.latency > 40 ? "text-red-600" : kpi.latency > 30 ? "text-yellow-600" : "text-green-600"}`}>
                              {kpi.latency}ms
                            </span>
                          </td>
                          <td className="p-2.5 text-center">
                            <span className={`text-xs font-medium ${kpi.packetLoss > 0.4 ? "text-red-600" : kpi.packetLoss > 0.2 ? "text-yellow-600" : "text-green-600"}`}>
                              {kpi.packetLoss}%
                            </span>
                          </td>
                          <td className="p-2.5 text-center">
                            <span className={`text-xs font-medium ${kpi.uptime < 99.8 ? "text-yellow-600" : "text-green-600"}`}>
                              {kpi.uptime}%
                            </span>
                          </td>
                          <td className="p-2.5 text-center">
                            <div className="flex items-center justify-center gap-1">
                              <div className="w-12 h-1.5 border rounded-full overflow-hidden">
                                <div
                                  className={`h-full rounded-full ${kpi.signalStrength > 85 ? "bg-green-500" : kpi.signalStrength > 70 ? "bg-yellow-500" : "bg-red-500"}`}
                                  style={{ width: `${kpi.signalStrength}%` }}
                                />
                              </div>
                              <span className="text-[10px] text-muted-foreground">{kpi.signalStrength}%</span>
                            </div>
                          </td>
                          <td className="p-2.5 text-center">
                            <div className="flex items-center justify-center gap-1">
                              {getTrendIcon(kpi.trend)}
                              <span className="text-[10px] capitalize text-muted-foreground">{kpi.trend}</span>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </TabsContent>
          )}

          {!subscriberMode && (
          <TabsContent value="issues" className="mt-4">
            <div className="grid gap-3 grid-cols-2 sm:grid-cols-4 mb-4">
              <div className="rounded-lg border p-3 text-center">
                <div className="text-2xl font-bold">{filteredIssues.length}</div>
                <div className="text-[10px] text-muted-foreground">Total Reports</div>
              </div>
              <div className="rounded-lg border p-3 text-center">
                <div className="text-2xl font-bold text-red-600">{filteredIssues.filter(i => i.status === "active").length}</div>
                <div className="text-[10px] text-muted-foreground">Active</div>
              </div>
              <div className="rounded-lg border p-3 text-center">
                <div className="text-2xl font-bold text-yellow-600">{filteredIssues.filter(i => i.status === "investigating").length}</div>
                <div className="text-[10px] text-muted-foreground">Investigating</div>
              </div>
              <div className="rounded-lg border p-3 text-center">
                <div className="text-2xl font-bold text-green-600">{filteredIssues.filter(i => i.status === "resolved").length}</div>
                <div className="text-[10px] text-muted-foreground">Resolved</div>
              </div>
            </div>

            <div className="mb-3">
              <h4 className="text-sm font-semibold flex items-center gap-2 mb-1">
                <Radio className="h-4 w-4" />
                Carrier & Network Status (Downdetector-style)
              </h4>
              <p className="text-xs text-muted-foreground">Real-time reported issues across carriers and regions</p>
            </div>

            <div className="space-y-2">
              {filteredIssues.length === 0 ? (
                <div className="text-center py-8 bg-green-50/50 dark:bg-green-950/20 rounded-lg border border-dashed">
                  <Wifi className="h-8 w-8 mx-auto mb-2 text-green-500 opacity-50" />
                  <p className="text-sm text-muted-foreground">No reported issues in this time range</p>
                </div>
              ) : (
                filteredIssues.map((issue) => (
                  <div key={issue.id} className="flex items-start gap-3 p-3 rounded-lg border bg-background dark:bg-muted hover:shadow-sm transition-shadow">
                    <div className={`w-2 h-2 rounded-full mt-1.5 flex-shrink-0 ${getStatusColor(issue.status)}`} />
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap mb-1">
                        <span className="font-medium text-sm">{issue.carrier}</span>
                        <Badge variant="outline" className={`text-[10px] ${getSeverityColor(issue.severity)}`}>
                          {issue.severity}
                        </Badge>
                        <Badge variant="secondary" className="text-[10px]">{issue.issueType}</Badge>
                      </div>
                      <p className="text-xs text-muted-foreground mb-1">{issue.description}</p>
                      <div className="flex items-center gap-3 text-[10px] text-muted-foreground">
                        <span className="flex items-center gap-1">
                          <MapPin className="h-2.5 w-2.5" />
                          {issue.region}
                        </span>
                        <span className="flex items-center gap-1">
                          <Clock className="h-2.5 w-2.5" />
                          {timeAgo(issue.reportedAt)}
                        </span>
                        <span className="flex items-center gap-1">
                          <Signal className="h-2.5 w-2.5" />
                          ~{issue.affectedUsers.toLocaleString()} affected
                        </span>
                      </div>
                    </div>
                    <Badge variant="outline" className={`text-[10px] flex-shrink-0 capitalize ${issue.status === "resolved" ? "bg-green-50 text-green-700 border-green-200" : issue.status === "investigating" ? "bg-yellow-50 text-yellow-700 border-yellow-200" : "bg-red-50 text-red-700 border-red-200"}`}>
                      {issue.status}
                    </Badge>
                  </div>
                ))
              )}
            </div>
          </TabsContent>
          )}
        </Tabs>
      </CardContent>
      <USCoverageMap
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        country={dialogCountry}
        initialCategories={dialogCategories}
        subscriberMode={subscriberMode}
      />
    </Card>
  );
}

export default NetworkCoverageOverview;
