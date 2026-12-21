import { useState, useMemo, useEffect } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Loader2, MapPin, Wifi, WifiOff, AlertTriangle, Info, Clock, Shield, ExternalLink } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";

type ExclusionCategory = "brand_excluded" | "no_coverage" | "temporary_outage";

interface DeadZone {
  id: string;
  h3Index: string;
  countryCode: string;
  coverageStatus: "dead_zone" | "partial" | "unverified";
  // Task #247 — exclusion category fields surfaced by /api/coverage/dead-zones.
  exclusionCategory?: ExclusionCategory | null;
  effectiveCategory?: ExclusionCategory | null;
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

interface BrandLite {
  id: string;
  name: string;
}

interface USCoverageMapProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  country: string;
  // Task #251 — when the dialog is opened from a per-category count chip on
  // the overview map, restrict the visible categories to just those passed in
  // so operators land directly on the slice they clicked.
  initialCategories?: ExclusionCategory[];
  // Task #433 — subscriber portal hides the admin-only "Edit in Exclusions"
  // deep-link.
  subscriberMode?: boolean;
}

// Task #247 — palette mirrors NetworkCoverageOverview CATEGORY_CHIPS dots.
const CATEGORY_PALETTE: Record<ExclusionCategory, { color: string; stroke: string; label: string }> = {
  brand_excluded:    { color: "#a855f7", stroke: "#7e22ce", label: "Brand-Excluded" },
  no_coverage:       { color: "#ef4444", stroke: "#b91c1c", label: "No Coverage" },
  temporary_outage:  { color: "#f97316", stroke: "#c2410c", label: "Temporary Outage" },
};

const ALL_CATEGORIES: ExclusionCategory[] = ["brand_excluded", "no_coverage", "temporary_outage"];

function getZoneCategory(z: DeadZone): ExclusionCategory | null {
  if (z.effectiveCategory) return z.effectiveCategory;
  if (z.exclusionCategory) return z.exclusionCategory;
  if (!z.isPermanent && z.expiresAt) return "temporary_outage";
  if (z.coverageStatus === "dead_zone" || z.coverageStatus === "partial" || z.coverageStatus === "unverified") {
    return "no_coverage";
  }
  return null;
}

const US_SVG_PATH = "M158.5,171.6l-2.4,1.5l-0.5,1.4l0.9,1.6l-1.6,0.5l-2.5-0.3l-1.1,0.6l-0.8,2.4l-0.3,2.6l-1.1,1.9l0.2,1.5l-2,1.1l0,1.7l-2.1,0.3l-1.7,1.1l-0.5,2.5l-1.9,3l-1.3,0.4l-0.3-1l-1.1-0.7l-3.7,0.9l-1.5,0.9l-2.3,0.4l-0.1,1.7l1.9,1.2l-0.5,1.3l0.3,1.6l-0.5,2.4l-2.3,1.7l-1.7,0.6l-0.7-0.9l-1.4,0.9l-0.4,1.7l-2.3,0.9l-0.4,1.9l-2.5-0.1l-2.5,0.7l-3,2.4l-1.2-0.2l-2.7,0.7l-0.7,1.5l-2.5,1.3l-1.5,2.3l0.1,1l-3.2,0.7l-2.8-0.4l-0.8,0.7l0.4,1.6l-2.9,1.9l-2.5,0.3l-3.9,2.7l-2.7,0.1l-3.7-1.7l-0.9,0.9l0.2,1.7l-1.1,0.6l-1.3-0.6l-1.5,0.5l-0.3,1l0.8,1.5l-2.3,1.9l-1.7-0.3l-0.5-1.2l-1.6-0.3l-0.5,2.1l-1.9,0.5l-1.9,2l-0.9-0.3l-1-1.4l-2.9-0.3l-0.2-1.1l1.3-2.3l-0.7-0.9l-1.8-0.2l-2.9,1.7l-1.7,2.9l-1.2-0.1l-0.9-1.7l0.9-2.2l-1.3-0.7l-1.9,0.7l-2.6-0.9l-0.6,1l0.7,2l-3,1.1l-0.7,1.3l-1.3-0.6l-0.9,0.8l-2.7-0.1l-0.2,1.1l1.5,0.9l-0.1,1.1l-2.7,0.7l-0.5-1.2l-1.9,0.3l-0.5-0.7l0.7-2.7l-1.2-2.1l-1.2-0.3l-0.3,0.8l-2.7-0.3l-0.5,1.7l-1.5,0.5l-2.6-2.4l-0.5-1.3l-0.9,0.3l0.2,1.7l-2.6,0.7l-0.1,0.9l1.3,0.5l-0.9,1.5l-0.1,1.9l-2.1,1.1l-0.1,1.5l-1.9,0.3l-0.3-1.1l-2.3,0.5l-0.3,1.1l-1.7,0.5l0,2.1l-2.9,2.3l0.5,1.5l-0.9,0.5l0.1,2.1l-1.3,1.5l-0.1,1.3l1.1,0.7l-0.3,1.9l-2.9,2.9l-0.7,2.5l0.9,1.9l0.1,1.7l-1.1,3.1l0.5,1.5l-0.5,2.7l0.5,1.1l-0.9,3.3l0.3,1.7l-0.9,0.3l-0.3,3.3l-1.5,3.1l0.3,2.1l-1.9,0.5l-0.1,1.5l0.7,1.7l-0.7,2.3l1.5,4.1l1.7,2.5l0.9,2.9l1.5,1.5l-0.5,1.9l1.1,1.9l-0.3,1.5l1.7,2.3l0.3,2.3l1.3,3.1l-0.1,2.5l0.9,0.9l1.9,0l0.5,1.9l1.5,1.7l0.1,1.3l0.9,0.3l1.3,2.3l2.7,1.1l0.9,2.3l1.9,0.9l0.7,1.3l2.3,0.5l0.3-0.7l1.5,0.5l0.9,1.9l2.1,0.3l0.7,1.1l3.1,1.9l1.1-0.3l2.1,1.1l0.9,1.3l1.1-0.1l0.7,0.9l1.9-0.3l1.1,1.3l1.7-0.3l1.5,1.1l0.9-0.1l0.5,1.5l2.1,0.9l0.1,2.3l2.5,2.1l-0.1,0.9l1.7,0.7l0.3,1.9l1.9,0.7l0.5,1.1l2.5,0.1l0.9,0.9l-0.5,1.3l2.5,0.9l0.1,0.9l1.7,0.1l0.5,1.1l1.9-0.1l0.7,1.1l2.7-0.1l1.1,0.7l0.1,1.1l1.7,0.5l0.5,1.1l-0.3,1.1l0.9,0.5l2.1-0.3l0.9,1.3l1.5-0.5l1.1,0.5l-0.1,1.9l2.1,0.7l0.5,1.7l1.7,0.3l0.1,0.9l1.7,0.5l1.3-0.7l1.1,0.5l0.1,1.5l1.9,0.7l0.9-0.5l0.7,0.5l2.1-0.3l0.7,1.3l1.3-0.3l0.9,0.9l1.1-0.5l1.7,0.9l0.1,1.1l1.5,0.7l0.7-0...";

const MEXICO_SVG_PATH = "M30.3,246.1l1.5,0.9l0.9,1.7l2.3,0.9l0.9,1.1l2.7,0.5l0.5,0.9l1.9,0.1l0.7,1.3l1.5,0.3l0.9,1.5l2.1,0.5l0.5,1.1l1.5,0.3l0.7,1.1l1.9,0.1l0.5,0.9l1.5,0.1l0.9,1.3l1.1,0.1l0.7,0.9l1.3,0.1l0.5,0.7l1.7,0.1l0.3,0.9l1.1,0.3l0.5,0.9l1.3,0.1l0.3,0.7l1.1,0.3l0.5,0.9l1.1,0.1l0.3,0.7l0.9,0.1l0.5,0.9l0.9,0.1l0.3,0.7l0.7,0.1l0.5,0.9l0.5,0.1l0.3,0.5l0.7,0.1l0.3,0.7l0.5,0.1l0.3,0.5l0.5,0.1l0.3,0.5l0.3,0.1l0.3,0.5l0.3,0.1l0.1,0.5l0.3,0.1l0.1,0.3l0.3,0.3l-0.1,0.3l0.3,0.5l-0.3,0.1l0.1,0.5l-0.3,0.1l-0.1,0.5l-0.3,0.1l-0.3,0.5l-0.3,0.1l-0.3,0.5l-0.5,0.1l-0.3,0.5l-0.5,0.1l-0.3,0.5l-0.7,0.1l-0.5,0.5l-0.5,0.1l-0.5,0.7l-0.7,0.1l-0.5,0.5l-0.9,0.1l-0.5,0.7l-0.9,0.1l-0.7,0.5l-1.1,0.1l-0.5,0.7l-1.1,0.1l-0.7,0.5l-1.3,0.1l-0.7,0.5l-1.3,0.3l-0.7,0.5l-1.5,0.1l-0.9,0.5l-1.5,0.3l-0.9,0.5l-1.7,0.1l-0.9,0.5l-1.9,0.3l-1.1,0.3l-1.9,0.3l-1.1,0.5l-2.1,0.1l-1.3,0.3l-2.1,0.3l-1.3,0.3l-2.3,0.1l-1.5,0.3l-2.5,0.1l-1.5,0.1l-2.5,0.1l-1.7,0.1l-2.7-0.1l-1.7-0.1l-2.7-0.3l-1.9-0.3l-2.7-0.5l-1.9-0.5l-2.5-0.7l-1.9-0.7l-2.3-0.9l-1.7-0.9l-2.1-1.1l-1.5-1.1l-1.9-1.3l-1.3-1.3l-1.5-1.5l-1.1-1.5l-1.1-1.7l-0.9-1.7l-0.7-1.9l-0.5-1.9l-0.3-2.1l-0.1-2.1l0.1-2.3l0.3-2.1l0.5-2.3l0.7-2.1l0.9-2.1l1.1-1.9l1.3-1.9l1.5-1.5l1.7-1.5l1.9-1.1l2.1-1.1l2.1-0.7l2.3-0.5l2.3-0.1l2.3,0.3l2.3,0.7l2.1,1.1l1.9,1.5l1.5,1.9l1.1,2.3z";

// Task #251 — Canada placeholder: a wide rounded rectangle covering most of
// the SVG canvas. We don't ship a detailed CA outline, so this gives the dots
// a labeled landmass to project onto when launched from a CA category click.
const CANADA_PLACEHOLDER_PATH = "M15,20 Q15,12 25,12 L185,12 Q195,12 195,22 L195,90 Q195,100 185,100 L25,100 Q15,100 15,90 Z";

export function USCoverageMap({ open, onOpenChange, country, initialCategories, subscriberMode = false }: USCoverageMapProps) {
  const [hoveredZone, setHoveredZone] = useState<DeadZone | null>(null);
  // Task #250 — sticky selection so the operator can click the deep-link
  // button without losing the hover tooltip the moment the cursor leaves.
  const [selectedZone, setSelectedZone] = useState<DeadZone | null>(null);
  const [visibleCategories, setVisibleCategories] = useState<Set<ExclusionCategory>>(
    () => new Set(initialCategories && initialCategories.length > 0 ? initialCategories : ALL_CATEGORIES),
  );

  // Task #251 — sync visible categories with the latest `initialCategories`
  // every time the dialog is (re)opened so a fresh chip-click always lands on
  // the requested slice.
  useEffect(() => {
    if (!open) return;
    setVisibleCategories(
      new Set(initialCategories && initialCategories.length > 0 ? initialCategories : ALL_CATEGORIES),
    );
  }, [open, initialCategories]);

  // Task #251 — accept ISO codes, full names, or the legacy "USA" alias for
  // every supported country (US, MX, CA) so chip-clicks from the overview map
  // always resolve to the right /api/coverage/dead-zones country filter.
  const normalizedCountry = country === "United States" || country === "USA" || country === "US" ? "US" :
                            country === "Mexico" || country === "MX" ? "MX" :
                            country === "Canada" || country === "CA" ? "CA" : country;
  
  const { data: deadZones = [], isLoading, error } = useQuery<DeadZone[]>({
    queryKey: ["/api/coverage/dead-zones", normalizedCountry],
    queryFn: async () => {
      const response = await fetch(`/api/coverage/dead-zones?country=${encodeURIComponent(normalizedCountry)}`);
      if (!response.ok) {
        throw new Error("Failed to fetch dead zones");
      }
      return response.json();
    },
    enabled: open,
  });

  // Brand directory for the brand_excluded hover tooltip (Task #247).
  const { data: brands = [] } = useQuery<BrandLite[]>({
    queryKey: ["/api/admin/brands"],
    queryFn: async () => {
      const res = await fetch("/api/admin/brands", { credentials: "include" });
      if (!res.ok) return [];
      return res.json();
    },
    enabled: open && !subscriberMode,
    staleTime: 5 * 60_000,
  });

  const brandNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const b of brands) map.set(b.id, b.name);
    return map;
  }, [brands]);

  const activeDeadZones = useMemo(
    () =>
      deadZones.filter((zone) => {
        if (zone.isPermanent) return true;
        if (!zone.expiresAt) return true;
        return new Date(zone.expiresAt) > new Date();
      }),
    [deadZones],
  );

  const visibleZones = useMemo(
    () =>
      activeDeadZones.filter((z) => {
        const cat = getZoneCategory(z);
        if (!cat) return true;
        return visibleCategories.has(cat);
      }),
    [activeDeadZones, visibleCategories],
  );

  const toggleCategory = (cat: ExclusionCategory) => {
    setVisibleCategories((prev) => {
      const next = new Set(prev);
      if (next.has(cat)) next.delete(cat);
      else next.add(cat);
      return next;
    });
  };

  const isUSA = normalizedCountry === "US";
  const isMexico = normalizedCountry === "MX";
  const isCanada = normalizedCountry === "CA";
  // Task #251 — Canada doesn't ship with a detailed SVG outline like US/MX,
  // so render a wide rounded-rect placeholder. Exclusion dots still project
  // onto it correctly via the CA branch in the lat/lng -> SVG math below, so
  // operators landing here from a CA category click see the right zones.
  const svgPath = isUSA
    ? US_SVG_PATH
    : isMexico
    ? MEXICO_SVG_PATH
    : isCanada
    ? CANADA_PLACEHOLDER_PATH
    : US_SVG_PATH;
  const viewBox = isUSA
    ? "0 0 200 150"
    : isMexico
    ? "0 0 100 120"
    : isCanada
    ? "0 0 200 120"
    : "0 0 200 150";

  const hoverCategory = hoveredZone ? getZoneCategory(hoveredZone) : null;
  const hoverBrandName = hoveredZone?.brandId
    ? brandNameById.get(hoveredZone.brandId) || hoveredZone.brandId
    : null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-4xl h-[80vh] flex flex-col">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <MapPin className="h-5 w-5" />
            Coverage Map - {country}
          </DialogTitle>
          <DialogDescription>
            Exclusion zones are colored by category. Toggle categories below to filter the overlay.
          </DialogDescription>
        </DialogHeader>

        <div className="flex gap-3 mb-2 text-xs flex-wrap items-center">
          <div className="flex items-center gap-1">
            <div className="w-3 h-3 rounded" style={{ backgroundColor: "#22c55e" }} />
            <span>Full Coverage</span>
          </div>
          {ALL_CATEGORIES.map((cat) => {
            const meta = CATEGORY_PALETTE[cat];
            const isOn = visibleCategories.has(cat);
            return (
              <button
                key={cat}
                type="button"
                onClick={() => toggleCategory(cat)}
                data-testid={`toggle-category-${cat}`}
                className={`flex items-center gap-1 px-2 py-1 rounded border transition-opacity ${
                  isOn ? "opacity-100" : "opacity-40 line-through"
                }`}
                title={isOn ? `Hide ${meta.label}` : `Show ${meta.label}`}
              >
                <div className="w-3 h-3 rounded" style={{ backgroundColor: meta.color }} />
                <span>{meta.label}</span>
              </button>
            );
          })}
        </div>

        <div className="flex-1 relative rounded-lg overflow-hidden border bg-blue-50">
          {isLoading && (
            <div className="absolute inset-0 flex items-center justify-center bg-background/80 z-10">
              <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
            </div>
          )}

          <svg
            viewBox={viewBox}
            className="w-full h-full"
            preserveAspectRatio="xMidYMid meet"
          >
            <defs>
              <linearGradient id="coverageGradient" x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stopColor="#22c55e" stopOpacity="0.8" />
                <stop offset="100%" stopColor="#16a34a" stopOpacity="0.9" />
              </linearGradient>
              <filter id="dropShadow">
                <feDropShadow dx="0.5" dy="0.5" stdDeviation="0.5" floodOpacity="0.3"/>
              </filter>
            </defs>
            
            <path
              d={svgPath}
              fill="url(#coverageGradient)"
              stroke="#15803d"
              strokeWidth="0.5"
              filter="url(#dropShadow)"
            />
            {isCanada && (
              <text
                x="105"
                y="60"
                textAnchor="middle"
                fontSize="8"
                fill="#15803d"
                fontWeight="600"
                opacity="0.6"
              >
                Canada
              </text>
            )}

            {visibleZones.map((zone, index) => {
              const lat = zone.metadata?.latitude;
              const lng = zone.metadata?.longitude;
              if (lat === undefined || lng === undefined) return null;

              // Task #251 — explicit projection per country. CA spans roughly
              // lat 42-72 / lng -141 to -52 over the 200x120 viewbox.
              const x = isUSA
                ? ((lng + 125) / 60) * 180 + 10
                : isCanada
                ? ((lng + 141) / 89) * 180 + 10
                : ((lng + 117) / 30) * 80 + 10;
              const y = isUSA
                ? ((49 - lat) / 25) * 100 + 25
                : isCanada
                ? ((72 - lat) / 30) * 88 + 12
                : ((32 - lat) / 20) * 80 + 20;

              const cat = getZoneCategory(zone) ?? "no_coverage";
              const palette = CATEGORY_PALETTE[cat];
              const isTemporary = cat === "temporary_outage";

              return (
                <g key={zone.id || index}>
                  <circle
                    cx={x}
                    cy={y}
                    r={3}
                    fill={palette.color}
                    fillOpacity={0.7}
                    stroke={palette.stroke}
                    strokeWidth={isTemporary ? 1 : 0.5}
                    strokeDasharray={isTemporary ? "2,1" : undefined}
                    className="cursor-pointer transition-all hover:r-4"
                    onMouseEnter={() => setHoveredZone(zone)}
                    onMouseLeave={() => setHoveredZone(null)}
                    onClick={() => setSelectedZone(zone)}
                  />
                  {isTemporary && (
                    <circle
                      cx={x}
                      cy={y}
                      r={5}
                      fill="none"
                      stroke={palette.stroke}
                      strokeWidth={0.5}
                      strokeDasharray="1,1"
                      className="animate-pulse"
                    />
                  )}
                </g>
              );
            })}
          </svg>

          {hoveredZone && (
            <div
              className="absolute top-4 right-4 bg-background dark:bg-muted p-3 rounded-lg shadow-lg border max-w-xs z-20"
              data-testid="zone-hover-card"
            >
              <div className="flex items-center gap-2 mb-2">
                {hoveredZone.coverageStatus === "dead_zone" ? (
                  <WifiOff className="h-4 w-4 text-red-500" />
                ) : (
                  <Wifi className="h-4 w-4 text-yellow-500" />
                )}
                <span className="font-medium capitalize">
                  {hoveredZone.coverageStatus.replace("_", " ")}
                </span>
                {hoverCategory && (
                  <Badge
                    variant="outline"
                    className="text-xs"
                    style={{
                      backgroundColor: `${CATEGORY_PALETTE[hoverCategory].color}22`,
                      borderColor: CATEGORY_PALETTE[hoverCategory].color,
                      color: CATEGORY_PALETTE[hoverCategory].color,
                    }}
                  >
                    {CATEGORY_PALETTE[hoverCategory].label}
                  </Badge>
                )}
              </div>
              {hoverCategory === "brand_excluded" && (
                <p className="text-xs text-muted-foreground flex items-center gap-1 mb-1">
                  <Shield className="h-3 w-3" />
                  {hoverBrandName ? `Brand: ${hoverBrandName}` : "Brand-scoped exclusion"}
                </p>
              )}
              {hoverCategory === "temporary_outage" && (
                <p className="text-xs text-muted-foreground flex items-center gap-1 mb-1">
                  <Clock className="h-3 w-3" />
                  {hoveredZone.outageStartsAt
                    ? `Started: ${new Date(hoveredZone.outageStartsAt).toLocaleString()}`
                    : "Outage start time unknown"}
                </p>
              )}
              {hoveredZone.metadata?.reason && (
                <p className="text-sm text-muted-foreground mb-1">
                  {hoveredZone.metadata.reason}
                </p>
              )}
              {hoveredZone.expiresAt && (
                <p className="text-xs text-muted-foreground">
                  Expires: {new Date(hoveredZone.expiresAt).toLocaleDateString()}
                </p>
              )}
              <p className="text-xs text-muted-foreground mt-1">
                Source: {hoveredZone.dataSource}
              </p>
            </div>
          )}
        </div>

        {selectedZone && (() => {
          const cat = getZoneCategory(selectedZone);
          const palette = cat ? CATEGORY_PALETTE[cat] : null;
          const deepLinkHref = !subscriberMode && selectedZone.id
            ? `/admin/coverage?openExclusion=hex:${selectedZone.id}${
                selectedZone.brandId ? `&brand=${selectedZone.brandId}` : ""
              }`
            : null;
          const brandName = selectedZone.brandId
            ? brandNameById.get(selectedZone.brandId) || selectedZone.brandId
            : null;
          return (
            <div className="mt-2 p-3 border rounded-lg bg-muted/50" data-testid="zone-selected-card">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-2">
                  {selectedZone.coverageStatus === "dead_zone" ? (
                    <WifiOff className="h-4 w-4 text-red-500" />
                  ) : (
                    <Wifi className="h-4 w-4 text-yellow-500" />
                  )}
                  <span className="font-medium capitalize text-sm">
                    {selectedZone.coverageStatus.replace("_", " ")}
                  </span>
                  {palette && cat && (
                    <Badge
                      variant="outline"
                      className="text-xs"
                      style={{
                        backgroundColor: `${palette.color}22`,
                        borderColor: palette.color,
                        color: palette.color,
                      }}
                    >
                      {palette.label}
                    </Badge>
                  )}
                  {brandName && (
                    <span className="text-xs text-muted-foreground">Brand: {brandName}</span>
                  )}
                </div>
                <div className="flex items-center gap-1">
                  {deepLinkHref && (
                    <Link href={deepLinkHref}>
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-7 text-xs"
                        data-testid="link-edit-exclusion"
                        onClick={() => onOpenChange(false)}
                      >
                        <ExternalLink className="h-3 w-3 mr-1" />
                        View / Edit in Exclusions
                      </Button>
                    </Link>
                  )}
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-7 text-xs"
                    onClick={() => setSelectedZone(null)}
                  >
                    Close
                  </Button>
                </div>
              </div>
            </div>
          );
        })()}

        {visibleZones.length > 0 && (
          <div className="mt-2 p-3 border rounded-lg bg-muted/50">
            <div className="flex items-center gap-2 mb-2">
              <AlertTriangle className="h-4 w-4 text-orange-500" />
              <span className="font-medium text-sm">
                {visibleZones.length} Visible Coverage Issue{visibleZones.length !== 1 ? "s" : ""}
                {visibleZones.length !== activeDeadZones.length && (
                  <span className="text-muted-foreground font-normal">
                    {" "}of {activeDeadZones.length}
                  </span>
                )}
              </span>
            </div>
            <div className="flex flex-wrap gap-2">
              {visibleZones.slice(0, 5).map((zone, i) => {
                const cat = getZoneCategory(zone);
                const palette = cat ? CATEGORY_PALETTE[cat] : null;
                return (
                  <Badge
                    key={zone.id || i}
                    variant="outline"
                    style={
                      palette
                        ? {
                            backgroundColor: `${palette.color}22`,
                            borderColor: palette.color,
                            color: palette.color,
                          }
                        : undefined
                    }
                  >
                    {zone.metadata?.reason || `Zone ${i + 1}`}
                    {cat === "temporary_outage" && <Clock className="h-3 w-3 ml-1" />}
                  </Badge>
                );
              })}
              {visibleZones.length > 5 && (
                <Badge variant="secondary">+{visibleZones.length - 5} more</Badge>
              )}
            </div>
          </div>
        )}

        {visibleZones.length === 0 && !isLoading && (
          <Alert className="mt-2">
            <Info className="h-4 w-4" />
            <AlertDescription>
              {error
                ? "No data to display for this region."
                : activeDeadZones.length === 0
                ? `No known dead zones reported. Full network coverage is available across ${country}.`
                : "All exclusion categories are hidden — toggle one above to see zones."}
            </AlertDescription>
          </Alert>
        )}
      </DialogContent>
    </Dialog>
  );
}

export default USCoverageMap;
