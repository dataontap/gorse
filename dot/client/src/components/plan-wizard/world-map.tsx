import { useEffect, useRef, useState } from "react";
import { select, type Selection } from "d3-selection";
import "d3-transition";
import { geoArea, geoPath, geoNaturalEarth1 } from "d3-geo";
import { zoom as d3Zoom, zoomIdentity, type ZoomBehavior } from "d3-zoom";
import { feature } from "topojson-client";
import { useFormContext } from "react-hook-form";
import { useQuery } from "@tanstack/react-query";
import worldData from "world-atlas/countries-50m.json";
import { coverageStatus, countryKey, countryLabel, territoryPoints } from "./coverage-countries";
import { Button } from "@/components/ui/button";
import { Plus, Minus, RotateCcw, X } from "lucide-react";

const atlas = feature(worldData as any, worldData.objects.countries as any) as any;
// Frame the main landmass of each selection. Outlying islands (notably the
// Aleutians across the date line) still render but don't force a world view.
const focusShapes = new Map<any, any>(
  atlas.features.map((d: any) => {
    if (d.geometry.type !== "MultiPolygon") return [d, d];
    const parts = d.geometry.coordinates.map((coordinates: any) => ({ type: "Polygon" as const, coordinates }));
    const largest = parts
      .map((part: any) => ({ part, area: geoArea(part) }))
      .reduce((a: any, b: any) => (a.area >= b.area ? a : b)).part;
    return [d, { ...d, geometry: largest }];
  }),
);
const empty: string[] = [];
const supportedEmpty: { countryName: string; countryCode?: string; isActive: boolean }[] = [];

interface WorldMapProps {
  className?: string;
}

export default function WorldMap({ className = "" }: WorldMapProps) {
  const svgRef = useRef<SVGSVGElement>(null);

  const zoomRef = useRef<ZoomBehavior<SVGSVGElement, unknown> | null>(null);
  const initialView = useRef<{ translate: [number, number]; scale: number } | null>(null);
  const form = useFormContext();
  const [tooltip, setTooltip] = useState<{
    show: boolean;
    x: number;
    y: number;
    country: string;
    status: string;
  }>({ show: false, x: 0, y: 0, country: "", status: "" });
  const [showInstructions, setShowInstructions] = useState(true);

  const selectedHomeCountry = form.watch("country");
  const enableRoaming = form.watch("enableRoaming");
  const selectedRoamingCountries = form.watch("selectedRoamingCountries") ?? empty;
  const roamingCoverage = form.watch("roamingCoverage");

  // Fetch supported roaming countries for "allCountries" mode
  const { data: supportedCountries = supportedEmpty } = useQuery<typeof supportedEmpty>({
    queryKey: ["/api/supported-roaming-countries"],
    enabled: enableRoaming && roamingCoverage === "allCountries",
  });

  useEffect(() => {
    if (!svgRef.current) return;

    const svg: Selection<SVGSVGElement, unknown, null, undefined> = select(svgRef.current);
    svg.interrupt().selectAll("*").remove();

    const containerWidth = svgRef.current.clientWidth || 800;
    const width = containerWidth;
    const height = width * 0.5; // Maintain aspect ratio

    svg.attr("width", width).attr("height", height).attr("viewBox", `0 0 ${width} ${height}`);

    // Create main group for zooming
    const g = svg.append("g");

    const roaming = !enableRoaming
      ? empty
      : roamingCoverage === "allCountries"
        ? supportedCountries.filter((c) => c.isActive).map((c) => c.countryName || c.countryCode || "")
        : selectedRoamingCountries;
    const getCountryStatus = coverageStatus(selectedHomeCountry, roaming);
    const points = Object.entries(territoryPoints)
      .filter(([code]) => getCountryStatus(code) !== "none")
      .map(([code, coordinates]) => ({
        type: "Feature",
        properties: { name: countryLabel(code) },
        geometry: { type: "Point", coordinates },
      }));
    const countries = { ...atlas, features: [...atlas.features, ...points] };
    const projection = geoNaturalEarth1().fitSize([width, height], atlas);
    const path = geoPath(projection);

    // Set up zoom behavior
    const zoomBehavior = d3Zoom<SVGSVGElement, unknown>()
      .scaleExtent([0.5, 8])
      .on("zoom", (event) => {
        g.attr("transform", event.transform);
      });

    svg.call(zoomBehavior);
    zoomRef.current = zoomBehavior;

    const getCountryColor = (status: string) => {
      switch (status) {
        case "home":
          return "#3B82F6"; // Blue - Home Network
        case "roam":
          return "#10B981"; // Green - Roaming Network
        case "both":
          return "#8B5CF6"; // Purple - Both
        case "blacklisted":
          return "#000000"; // Black - Blacklisted/Policy
        default:
          return "#E5E7EB"; // Light gray - Not Configured
      }
    };

    const getStatusLabel = (status: string) => {
      switch (status) {
        case "home":
          return "Home Network";
        case "roam":
          return "Roaming Network";
        case "both":
          return "Home & Roaming";
        case "blacklisted":
          return "Policy: Service Unavailable";
        default:
          return "Not Configured";
      }
    };

    const selected = countries.features.filter((d: any) =>
      ["home", "roam", "both"].includes(getCountryStatus(d.properties.name)),
    );
    const bounds = path.bounds({
      type: "FeatureCollection",
      features: selected.length ? selected.map((d: any) => focusShapes.get(d) ?? d) : atlas.features,
    });
    const [[left, top], [right, bottom]] = bounds;
    const scale = Math.min(8, 0.91 / Math.max((right - left) / width, (bottom - top) / height));
    const translate: [number, number] = [
      (width - scale * (left + right)) / 2,
      (height - scale * (top + bottom)) / 2,
    ];
    initialView.current = { translate, scale };
    path.pointRadius(3 / scale);

    // Give tiny selected islands and city-states a visible target on mobile.
    for (const d of selected) {
      if (d.geometry.type === "Point" || path.area(d) * scale * scale >= 12) continue;
      const [x, y] = path.centroid(focusShapes.get(d) ?? d);
      const coords = projection.invert?.([x, y]);
      if (coords) countries.features.push({ ...d, geometry: { type: "Point", coordinates: coords } });
    }

    // Draw countries
    g.selectAll("path")
      .data(countries.features)
      .enter()
      .append("path")
      .attr("d", (d: any) => path(d) || "")
      .attr("data-country", (d: any) => countryKey(d.properties.name))
      .attr("fill", (d: any) => getCountryColor(getCountryStatus(d.properties.name)))
      .attr("stroke", "#94A3B8")
      .attr("vector-effect", "non-scaling-stroke")
      .attr("stroke-width", 0.5)
      .style("cursor", "pointer")
      .on("mouseenter", function (event: MouseEvent, d: any) {
        const properties = d.properties;
        const countryName = properties?.name || "";
        const status = getCountryStatus(countryName);

        select(this).attr("stroke-width", 1).attr("stroke", "#6B7280");

        setTooltip({
          show: true,
          x: event.clientX + 10,
          y: event.clientY - 10,
          country: countryName,
          status: getStatusLabel(status),
        });
      })
      .on("mousemove", function (event: MouseEvent) {
        setTooltip((prev) => ({
          ...prev,
          x: event.clientX + 10,
          y: event.clientY - 10,
        }));
      })
      .on("mouseleave", function () {
        select(this).attr("stroke-width", 0.5).attr("stroke", "#94A3B8");
        setTooltip({ show: false, x: 0, y: 0, country: "", status: "" });
      });

    svg.call(zoomBehavior.transform, zoomIdentity.translate(...translate).scale(scale));
    return () => {
      svg.interrupt().on(".zoom", null);
    };
  }, [selectedHomeCountry, enableRoaming, selectedRoamingCountries, roamingCoverage, supportedCountries]);

  const handleZoomIn = () => {
    if (svgRef.current && zoomRef.current) {
      const svg: Selection<SVGSVGElement, unknown, null, undefined> = select(svgRef.current);
      svg.transition().duration(300).call(zoomRef.current.scaleBy, 1.5);
    }
  };

  const handleZoomOut = () => {
    if (svgRef.current && zoomRef.current) {
      const svg: Selection<SVGSVGElement, unknown, null, undefined> = select(svgRef.current);
      svg
        .transition()
        .duration(300)
        .call(zoomRef.current.scaleBy, 1 / 1.5);
    }
  };

  const handleReset = () => {
    if (svgRef.current && zoomRef.current && initialView.current) {
      const svg: Selection<SVGSVGElement, unknown, null, undefined> = select(svgRef.current);
      const { translate, scale } = initialView.current;
      svg
        .transition()
        .duration(500)
        .call(zoomRef.current.transform, zoomIdentity.translate(translate[0], translate[1]).scale(scale));
    }
  };

  return (
    <div className={`relative ${className}`}>
      <div className="bg-background rounded-lg border p-6">
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-lg font-semibold">Coverage Map</h3>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handleZoomIn}
              className="p-2 h-8 w-8"
              title="Zoom In"
            >
              <Plus className="h-4 w-4" />
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handleZoomOut}
              className="p-2 h-8 w-8"
              title="Zoom Out"
            >
              <Minus className="h-4 w-4" />
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handleReset}
              className="p-2 h-8 w-8"
              title="Reset View"
            >
              <RotateCcw className="h-4 w-4" />
            </Button>
          </div>
        </div>
        <div className="mb-4">
          <div className="grid grid-cols-2 md:flex md:items-center gap-4 md:gap-6 text-sm">
            <div className="flex items-center gap-2">
              <div className="w-4 h-4 bg-blue-500 rounded"></div>
              <span>Home Network</span>
            </div>
            <div className="flex items-center gap-2">
              <div className="w-4 h-4 bg-[#10B981] rounded"></div>
              <span>Roaming Network</span>
            </div>
            <div className="flex items-center gap-2">
              <div className="w-4 h-4 bg-[#8B5CF6] rounded"></div>
              <span>Both</span>
            </div>
            <div className="flex items-center gap-2">
              <div className="w-4 h-4 bg-black rounded"></div>
              <span>Policy Restriction</span>
            </div>
            <div className="flex items-center gap-2">
              <div className="w-4 h-4 border bg-[#E5E7EB] rounded"></div>
              <span>Not Configured</span>
            </div>
          </div>
        </div>
        <div className="relative">
          <svg ref={svgRef} className="w-full h-auto touch-manipulation"></svg>
          {showInstructions && (
            <div className="mt-2 text-xs text-muted-foreground bg-background/80 px-2 py-1 rounded flex items-center gap-2">
              <span>Use pinch to zoom on mobile • Drag to pan</span>
              <button
                type="button"
                onClick={() => setShowInstructions(false)}
                className="text-muted-foreground hover:text-muted-foreground p-0.5"
                title="Dismiss instructions"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          )}
        </div>
      </div>

      {tooltip.show && (
        <div
          className="fixed z-50 background text-white text-sm rounded shadow-lg pointer-events-auto"
          style={{ left: tooltip.x, top: tooltip.y }}
        >
          <div className="flex items-start justify-between px-3 py-2">
            <div className="flex-1">
              <div className="font-medium">{tooltip.country}</div>
              <div className="text-muted-foreground">{tooltip.status}</div>
            </div>
            <button
              type="button"
              onClick={() => setTooltip({ show: false, x: 0, y: 0, country: "", status: "" })}
              className="text-muted-foreground hover:text-gray-200 ml-2 p-0.5 flex-shrink-0"
              title="Dismiss"
            >
              <X className="h-3 w-3" />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
