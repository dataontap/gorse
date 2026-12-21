import { useState, useEffect, useCallback, useRef, useMemo } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Loader2, MapPin, Navigation, Wifi, WifiOff, AlertTriangle, RefreshCw, Clock, Shield, ExternalLink } from "lucide-react";
import { latLngToCell, cellToBoundary } from "h3-js";
import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";

declare global {
  interface Window {
    google: typeof google;
  }
}

type ExclusionCategory = "brand_excluded" | "no_coverage" | "temporary_outage";

interface CoverageHexagon {
  // Task #250 — id surfaces so the selected-hex panel can deep-link into
  // the Exclusions Management drawer on /admin/coverage.
  id?: string;
  h3Index: string;
  coverageStatus: "covered" | "partial" | "dead_zone" | "unverified";
  signalStrength?: number;
  networkType?: string;
  // Task #247 — exclusion category fields surfaced by /api/coverage/hexagons.
  exclusionCategory?: ExclusionCategory | null;
  effectiveCategory?: ExclusionCategory | null;
  brandId?: string | null;
  outageStartsAt?: string | null;
}

interface BrandLite {
  id: string;
  name: string;
}

interface CoverageMapProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  country: string;
  onLocationSelect?: (lat: number, lng: number, h3Index: string) => void;
  // Task #251 — when launched from a per-category count chip on the overview
  // map, restrict the visible categories so the dialog opens already filtered
  // to the slice the operator clicked.
  initialCategories?: ExclusionCategory[];
}

const COUNTRY_CENTERS: Record<string, { lat: number; lng: number; zoom: number }> = {
  "USA": { lat: 39.8283, lng: -98.5795, zoom: 4 },
  "United States": { lat: 39.8283, lng: -98.5795, zoom: 4 },
  "Mexico": { lat: 23.6345, lng: -102.5528, zoom: 5 },
};

// Task #247 — palette mirrors NetworkCoverageOverview CATEGORY_CHIPS dots so
// the dialog map and the inline overview legend stay visually aligned.
const CATEGORY_PALETTE: Record<ExclusionCategory, { color: string; label: string }> = {
  brand_excluded: { color: "#a855f7", label: "Brand-Excluded" },
  no_coverage: { color: "#ef4444", label: "No Coverage" },
  temporary_outage: { color: "#f97316", label: "Temporary Outage" },
};

// Fallback for rows that aren't an exclusion at all (e.g. fully covered).
const COVERED_COLOR = "#22c55e";
const UNVERIFIED_COLOR = "#6b7280";

function getHexCategory(h: CoverageHexagon): ExclusionCategory | null {
  if (h.effectiveCategory) return h.effectiveCategory;
  if (h.exclusionCategory) return h.exclusionCategory;
  if (h.coverageStatus === "dead_zone" || h.coverageStatus === "partial" || h.coverageStatus === "unverified") {
    return "no_coverage";
  }
  return null;
}

function getHexColor(h: CoverageHexagon): string {
  const cat = getHexCategory(h);
  if (cat) return CATEGORY_PALETTE[cat].color;
  if (h.coverageStatus === "covered") return COVERED_COLOR;
  return UNVERIFIED_COLOR;
}

const H3_RESOLUTION = 15;
const ALL_CATEGORIES: ExclusionCategory[] = ["brand_excluded", "no_coverage", "temporary_outage"];

export function CoverageMap({ open, onOpenChange, country, onLocationSelect, initialCategories }: CoverageMapProps) {
  const mapRef = useRef<HTMLDivElement>(null);
  const googleMapRef = useRef<google.maps.Map | null>(null);
  const hexagonPolygonsRef = useRef<google.maps.Polygon[]>([]);
  const userMarkerRef = useRef<google.maps.Marker | null>(null);
  
  const [isLoading, setIsLoading] = useState(true);
  const [userLocation, setUserLocation] = useState<{ lat: number; lng: number } | null>(null);
  const [locationPermission, setLocationPermission] = useState<"granted" | "denied" | "prompt">("prompt");
  const [coverageData, setCoverageData] = useState<CoverageHexagon[]>([]);
  const [selectedHexagon, setSelectedHexagon] = useState<CoverageHexagon | null>(null);
  const [hoveredHexagon, setHoveredHexagon] = useState<CoverageHexagon | null>(null);
  const [mapError, setMapError] = useState<string | null>(null);
  const [visibleCategories, setVisibleCategories] = useState<Set<ExclusionCategory>>(
    () => new Set(initialCategories && initialCategories.length > 0 ? initialCategories : ALL_CATEGORIES),
  );

  // Task #251 — re-sync the visible-category set whenever the dialog reopens
  // (or the requested initial slice changes) so chip-clicks from the overview
  // map always land on the right filter.
  useEffect(() => {
    if (!open) return;
    setVisibleCategories(
      new Set(initialCategories && initialCategories.length > 0 ? initialCategories : ALL_CATEGORIES),
    );
  }, [open, initialCategories]);

  const countryCenter = COUNTRY_CENTERS[country] || COUNTRY_CENTERS["USA"];

  // Task #247 — brand directory used to display the brand *name* (not just id)
  // when hovering a brand_excluded hexagon. Fails open to an empty list.
  const { data: brands = [] } = useQuery<BrandLite[]>({
    queryKey: ["/api/admin/brands"],
    queryFn: async () => {
      const res = await fetch("/api/admin/brands", { credentials: "include" });
      if (!res.ok) return [];
      return res.json();
    },
    enabled: open,
    staleTime: 5 * 60_000,
  });

  const brandNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const b of brands) map.set(b.id, b.name);
    return map;
  }, [brands]);

  const loadGoogleMaps = useCallback(() => {
    return new Promise<void>((resolve, reject) => {
      if (window.google?.maps) {
        resolve();
        return;
      }

      const apiKey = import.meta.env.VITE_GOOGLE_MAPS_API_KEY;
      // In Replit, env vars might be strings with template interpolation or empty
      if (!apiKey || apiKey.includes("${")) {
        console.warn("VITE_GOOGLE_MAPS_API_KEY is missing or invalid. Using mock map initialization.");
        // Mock window.google.maps if API key is missing to avoid infinite load
        window.google = {
          maps: {
            Map: class { 
              setCenter() {} 
              setZoom() {} 
              getBounds() { return null; }
              addListener() {}
            },
            SymbolPath: { CIRCLE: 0 },
            Polygon: class { setMap() {} addListener() {} },
            Marker: class { setMap() {} },
            LatLngBounds: class {},
          } as any
        };
        resolve();
        return;
      }

      const script = document.createElement("script");
      script.src = `https://maps.googleapis.com/maps/api/js?key=${apiKey}&libraries=geometry`;
      script.async = true;
      script.defer = true;
      script.onload = () => resolve();
      script.onerror = () => reject(new Error("Failed to load Google Maps"));
      document.head.appendChild(script);
    });
  }, []);

  const fetchCoverageData = useCallback(async (bounds: google.maps.LatLngBounds) => {
    try {
      const ne = bounds.getNorthEast();
      const sw = bounds.getSouthWest();
      
      const response = await fetch(
        `/api/coverage/hexagons?country=${country}&neLat=${ne.lat()}&neLng=${ne.lng()}&swLat=${sw.lat()}&swLng=${sw.lng()}`
      );
      
      if (response.ok) {
        const data = await response.json();
        setCoverageData(data.hexagons || []);
      }
    } catch (error) {
      console.error("Error fetching coverage data:", error);
    }
  }, [country]);

  // Filtered list — covered cells are always shown; only category-tagged cells
  // are hidden by the legend toggles, since those are the ones operators want
  // to triage.
  const visibleHexagons = useMemo(() => {
    return coverageData.filter((h) => {
      const cat = getHexCategory(h);
      if (!cat) return true;
      return visibleCategories.has(cat);
    });
  }, [coverageData, visibleCategories]);

  const drawHexagons = useCallback((hexagons: CoverageHexagon[]) => {
    hexagonPolygonsRef.current.forEach(polygon => polygon.setMap(null));
    hexagonPolygonsRef.current = [];

    if (!googleMapRef.current) return;

    hexagons.forEach(hexagon => {
      try {
        const boundary = cellToBoundary(hexagon.h3Index, true);
        const paths = boundary.map(([lng, lat]) => ({ lat, lng }));
        const color = getHexColor(hexagon);

        const polygon = new google.maps.Polygon({
          paths,
          strokeColor: color,
          strokeOpacity: 0.85,
          strokeWeight: 1,
          fillColor: color,
          fillOpacity: 0.4,
          map: googleMapRef.current,
        });

        polygon.addListener("click", () => {
          setSelectedHexagon(hexagon);
        });
        polygon.addListener("mouseover", () => {
          setHoveredHexagon(hexagon);
        });
        polygon.addListener("mouseout", () => {
          setHoveredHexagon((curr) => (curr === hexagon ? null : curr));
        });

        hexagonPolygonsRef.current.push(polygon);
      } catch (e) {
        console.error("Error drawing hexagon:", e);
      }
    });
  }, []);

  const initializeMap = useCallback(async () => {
    if (!mapRef.current) return;

    try {
      await loadGoogleMaps();
      
      const apiKey = import.meta.env.VITE_GOOGLE_MAPS_API_KEY;
      const map = new google.maps.Map(mapRef.current, {
        center: { lat: countryCenter.lat, lng: countryCenter.lng },
        zoom: countryCenter.zoom,
        mapTypeId: "roadmap",
        styles: [
          { featureType: "poi", stylers: [{ visibility: "off" }] },
          { featureType: "transit", stylers: [{ visibility: "off" }] },
        ],
      });

      googleMapRef.current = map;

      if (!apiKey || apiKey.includes("${")) {
        setMapError("Google Maps API key is not configured. Please add VITE_GOOGLE_MAPS_API_KEY to your environment.");
      }

      map.addListener("idle", () => {
        const bounds = map.getBounds();
        if (bounds) {
          fetchCoverageData(bounds);
        }
      });

      map.addListener("click", (e: google.maps.MapMouseEvent) => {
        if (e.latLng) {
          const lat = e.latLng.lat();
          const lng = e.latLng.lng();
          const h3Index = latLngToCell(lat, lng, H3_RESOLUTION);
          
          if (onLocationSelect) {
            onLocationSelect(lat, lng, h3Index);
          }
        }
      });

      setIsLoading(false);
    } catch (error) {
      console.error("Error initializing map:", error);
      setMapError("Failed to load the map. Please check your API key.");
      setIsLoading(false);
    }
  }, [loadGoogleMaps, countryCenter, fetchCoverageData, onLocationSelect]);

  const requestLocationPermission = useCallback(async () => {
    if (!navigator.geolocation) {
      setLocationPermission("denied");
      return;
    }

    try {
      const position = await new Promise<GeolocationPosition>((resolve, reject) => {
        navigator.geolocation.getCurrentPosition(resolve, reject, {
          enableHighAccuracy: true,
          timeout: 10000,
          maximumAge: 0,
        });
      });

      const { latitude, longitude } = position.coords;
      setUserLocation({ lat: latitude, lng: longitude });
      setLocationPermission("granted");

      if (googleMapRef.current) {
        googleMapRef.current.setCenter({ lat: latitude, lng: longitude });
        googleMapRef.current.setZoom(15);

        if (userMarkerRef.current) {
          userMarkerRef.current.setMap(null);
        }

        userMarkerRef.current = new google.maps.Marker({
          position: { lat: latitude, lng: longitude },
          map: googleMapRef.current,
          icon: {
            path: google.maps.SymbolPath.CIRCLE,
            scale: 10,
            fillColor: "#3b82f6",
            fillOpacity: 1,
            strokeColor: "#ffffff",
            strokeWeight: 3,
          },
          title: "Your Location",
        });
      }
    } catch (error) {
      console.error("Geolocation error:", error);
      setLocationPermission("denied");
    }
  }, []);

  useEffect(() => {
    if (open) {
      initializeMap();
    }

    return () => {
      hexagonPolygonsRef.current.forEach(polygon => polygon.setMap(null));
      hexagonPolygonsRef.current = [];
      if (userMarkerRef.current) {
        userMarkerRef.current.setMap(null);
      }
    };
  }, [open, initializeMap]);

  useEffect(() => {
    drawHexagons(visibleHexagons);
  }, [visibleHexagons, drawHexagons]);

  const goToUserLocation = () => {
    if (userLocation && googleMapRef.current) {
      googleMapRef.current.setCenter(userLocation);
      googleMapRef.current.setZoom(15);
    } else {
      requestLocationPermission();
    }
  };

  const resetToCountry = () => {
    if (googleMapRef.current) {
      googleMapRef.current.setCenter({ lat: countryCenter.lat, lng: countryCenter.lng });
      googleMapRef.current.setZoom(countryCenter.zoom);
    }
  };

  const toggleCategory = (cat: ExclusionCategory) => {
    setVisibleCategories((prev) => {
      const next = new Set(prev);
      if (next.has(cat)) next.delete(cat);
      else next.add(cat);
      return next;
    });
  };

  const hoverCategory = hoveredHexagon ? getHexCategory(hoveredHexagon) : null;
  const hoverBrandName = hoveredHexagon?.brandId
    ? brandNameById.get(hoveredHexagon.brandId) || hoveredHexagon.brandId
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
            Hexagons are colored by exclusion category. Toggle categories below to focus on brand-blocked, no-coverage, or temporary-outage cells.
          </DialogDescription>
        </DialogHeader>

        <div className="flex gap-2 mb-2">
          <Button
            variant="outline"
            size="sm"
            onClick={goToUserLocation}
            disabled={isLoading}
          >
            <Navigation className="h-4 w-4 mr-1" />
            {locationPermission === "granted" ? "My Location" : "Share Location"}
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={resetToCountry}
            disabled={isLoading}
          >
            <RefreshCw className="h-4 w-4 mr-1" />
            Reset View
          </Button>
        </div>

        {locationPermission === "denied" && (
          <Alert className="mb-2">
            <AlertTriangle className="h-4 w-4" />
            <AlertDescription>
              Location access was denied. You can still navigate the map manually.
            </AlertDescription>
          </Alert>
        )}

        {/* Category toggles double as the legend (Task #247). */}
        <div className="flex gap-3 mb-2 text-xs flex-wrap items-center">
          <div className="flex items-center gap-1">
            <div className="w-3 h-3 rounded" style={{ backgroundColor: COVERED_COLOR }} />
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

        <div className="flex-1 relative rounded-lg overflow-hidden border">
          {isLoading && (
            <div className="absolute inset-0 flex items-center justify-center bg-background/80 z-0">
              <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
            </div>
          )}
          
          {mapError && (
            <div className="absolute inset-0 flex items-center justify-center bg-background z-0">
              <Alert variant="destructive" className="max-w-md">
                <AlertTriangle className="h-4 w-4" />
                <AlertDescription>{mapError}</AlertDescription>
              </Alert>
            </div>
          )}
          
          <div ref={mapRef} className="relative z-0 w-full h-full" />

          {/* Hover tooltip — pinned in the upper-right of the map area so it
              never collides with the user-location/Reset controls. */}
          {hoveredHexagon && hoverCategory && (
            <div
              className="absolute top-2 right-2 bg-background dark:bg-muted p-2.5 rounded-md shadow-md border text-xs z-10 max-w-[240px]"
              data-testid="hex-hover-card"
            >
              <div className="flex items-center gap-1.5 font-medium mb-1">
                <div
                  className="w-2.5 h-2.5 rounded"
                  style={{ backgroundColor: CATEGORY_PALETTE[hoverCategory].color }}
                />
                {CATEGORY_PALETTE[hoverCategory].label}
              </div>
              {hoverCategory === "brand_excluded" && (
                <div className="flex items-center gap-1 text-muted-foreground">
                  <Shield className="h-3 w-3" />
                  <span>{hoverBrandName ? `Brand: ${hoverBrandName}` : "Brand-scoped exclusion"}</span>
                </div>
              )}
              {hoverCategory === "temporary_outage" && hoveredHexagon.outageStartsAt && (
                <div className="flex items-center gap-1 text-muted-foreground">
                  <Clock className="h-3 w-3" />
                  <span>Started: {new Date(hoveredHexagon.outageStartsAt).toLocaleString()}</span>
                </div>
              )}
              {hoverCategory === "temporary_outage" && !hoveredHexagon.outageStartsAt && (
                <div className="text-muted-foreground">Outage start time unknown</div>
              )}
            </div>
          )}
        </div>

        {selectedHexagon && (() => {
          const selCat = getHexCategory(selectedHexagon);
          // Task #250 — only offer the deep-link when the hex actually maps to
          // an exclusion record (i.e. has a category and a server-side id).
          const deepLinkHref = selectedHexagon.id && selCat
            ? `/admin/coverage?openExclusion=hex:${selectedHexagon.id}${
                selectedHexagon.brandId ? `&brand=${selectedHexagon.brandId}` : ""
              }`
            : null;
          return (
          <div className="mt-2 p-3 border rounded-lg bg-muted/50">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                {selectedHexagon.coverageStatus === "covered" ? (
                  <Wifi className="h-5 w-5 text-green-500" />
                ) : selectedHexagon.coverageStatus === "dead_zone" ? (
                  <WifiOff className="h-5 w-5 text-red-500" />
                ) : (
                  <Wifi className="h-5 w-5 text-yellow-500" />
                )}
                <span className="font-medium capitalize">
                  {selectedHexagon.coverageStatus.replace("_", " ")}
                </span>
                {(() => {
                  const cat = getHexCategory(selectedHexagon);
                  if (!cat) return null;
                  return (
                    <Badge
                      variant="outline"
                      style={{
                        backgroundColor: `${CATEGORY_PALETTE[cat].color}22`,
                        borderColor: CATEGORY_PALETTE[cat].color,
                        color: CATEGORY_PALETTE[cat].color,
                      }}
                    >
                      {CATEGORY_PALETTE[cat].label}
                    </Badge>
                  );
                })()}
              </div>
              <div className="flex gap-2">
                {selectedHexagon.networkType && (
                  <Badge variant="secondary">{selectedHexagon.networkType}</Badge>
                )}
                {selectedHexagon.signalStrength !== undefined && (
                  <Badge variant="outline">Signal: {selectedHexagon.signalStrength}%</Badge>
                )}
              </div>
            </div>
            {selectedHexagon.brandId && (
              <p className="text-xs text-muted-foreground mt-1">
                Brand: {brandNameById.get(selectedHexagon.brandId) || selectedHexagon.brandId}
              </p>
            )}
            {selectedHexagon.outageStartsAt && (
              <p className="text-xs text-muted-foreground mt-1">
                Outage started: {new Date(selectedHexagon.outageStartsAt).toLocaleString()}
              </p>
            )}
            <p className="text-xs text-muted-foreground mt-1">
              H3 Index: {selectedHexagon.h3Index}
            </p>
            {deepLinkHref && (
              <div className="mt-2">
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
              </div>
            )}
          </div>
          );
        })()}
      </DialogContent>
    </Dialog>
  );
}

export default CoverageMap;
