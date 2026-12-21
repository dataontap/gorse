import { useCallback, useEffect, useMemo, useState } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { MetricInfo } from "@/components/metric-info";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Satellite, BarChart3, ArrowUp, ArrowDown } from "lucide-react";
import {
  SATELLITE_USAGE_MOCK,
  SATELLITE_THEME,
  formatAltitude,
  PENDING_SATELLITES,
  SAT_AVG_DATA_MB_PER_SESSION,
  simulateLaunchedUsage,
} from "@/lib/satellite-usage-mock";
import { SatelliteOrbitMap } from "@/components/wnoc/satellite-orbit-map";

/** How often launched satellites refresh their simulated live usage. */
const USAGE_TICK_MS = 4000;

export function MetricComparisonBar({ label, current, historical, benchmark, unit, higherIsBetter = true }: {
  label: string;
  current: number;
  historical: number | null;
  benchmark: number;
  unit: string;
  higherIsBetter?: boolean;
}) {
  const maxVal = Math.max(current, historical || 0, benchmark) * 1.2 || 1;
  const currentPct = Math.min((current / maxVal) * 100, 100);
  const historicalPct = historical !== null ? Math.min((historical / maxVal) * 100, 100) : 0;
  const benchmarkPct = Math.min((benchmark / maxVal) * 100, 100);

  const diff = benchmark > 0 ? ((current - benchmark) / benchmark) * 100 : 0;
  const isGood = higherIsBetter ? diff >= 0 : diff <= 0;

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <span className="text-sm font-medium">{label}</span>
        <div className="flex items-center gap-2">
          <span className={`text-sm font-semibold ${isGood ? "text-green-600" : "text-red-500"}`}>
            {current.toFixed(1)}{unit}
          </span>
          {diff !== 0 && (
            <Badge variant="outline" className={`text-[10px] ${isGood ? "border-green-300 text-green-700 bg-green-50" : "border-red-300 text-red-700 bg-red-50"}`}>
              {isGood ? <ArrowUp className="h-2.5 w-2.5 mr-0.5" /> : <ArrowDown className="h-2.5 w-2.5 mr-0.5" />}
              {Math.abs(diff).toFixed(1)}%
            </Badge>
          )}
        </div>
      </div>
      <div className="space-y-1">
        <div className="flex items-center gap-2">
          <span className="text-[10px] text-muted-foreground w-16 shrink-0">Current</span>
          <div className="flex-1 h-3 bg-muted rounded-full overflow-hidden">
            <div className={`h-full rounded-full ${isGood ? "bg-green-500" : "bg-red-400"}`} style={{ width: `${currentPct}%` }} />
          </div>
        </div>
        {historical !== null && (
          <div className="flex items-center gap-2">
            <span className="text-[10px] text-muted-foreground w-16 shrink-0">Historical</span>
            <div className="flex-1 h-3 bg-muted rounded-full overflow-hidden">
              <div className="h-full rounded-full bg-blue-400" style={{ width: `${historicalPct}%` }} />
            </div>
            <span className="text-[10px] text-muted-foreground">{historical.toFixed(1)}{unit}</span>
          </div>
        )}
        <div className="flex items-center gap-2">
          <span className="text-[10px] text-muted-foreground w-16 shrink-0">Industry</span>
          <div className="flex-1 h-3 bg-muted rounded-full overflow-hidden">
            <div className="h-full rounded-full bg-purple-400" style={{ width: `${benchmarkPct}%` }} />
          </div>
          <span className="text-[10px] text-muted-foreground">{benchmark.toFixed(1)}{unit}</span>
        </div>
      </div>
    </div>
  );
}

export function MetricSparkline({ data, unit }: { data: number[]; unit: string }) {
  const width = 240;
  const height = 64;
  const pad = 4;
  const min = Math.min(...data);
  const max = Math.max(...data);
  const span = max - min || 1;

  const points = data.map((v, i) => {
    const x = pad + (i / (data.length - 1)) * (width - pad * 2);
    const y = height - pad - ((v - min) / span) * (height - pad * 2);
    return { x, y };
  });

  const linePath = points.map((p, i) => `${i === 0 ? "M" : "L"}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
  const areaPath = `${linePath} L${points[points.length - 1].x.toFixed(1)},${height - pad} L${points[0].x.toFixed(1)},${height - pad} Z`;
  const last = points[points.length - 1];

  return (
    <div className="flex h-full flex-col justify-center rounded-lg border border-indigo-100 bg-gradient-to-br from-indigo-50/60 to-violet-50/60 p-4">
      <div className="flex items-center justify-between">
        <span className="text-sm font-medium">Download Speed Trend</span>
        <span className={`text-sm font-semibold ${SATELLITE_THEME.textDark}`}>
          {data[data.length - 1].toFixed(0)}{unit}
        </span>
      </div>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="mt-3 w-full"
        preserveAspectRatio="none"
        role="img"
        aria-label="Mock download speed trend"
      >
        <path d={areaPath} fill="currentColor" className="text-indigo-500/10" />
        <path
          d={linePath}
          fill="none"
          stroke="currentColor"
          strokeWidth={2}
          strokeLinecap="round"
          strokeLinejoin="round"
          className="text-indigo-500"
          vectorEffect="non-scaling-stroke"
        />
        <circle cx={last.x} cy={last.y} r={3} className="fill-indigo-600" />
      </svg>
      <p className="mt-2 text-[10px] text-amber-600">Mock data — pending reporting API</p>
    </div>
  );
}

export function SatelliteBenchmarkCard() {
  return (
    <Card className="border-indigo-200">
      <CardHeader>
        <CardTitle className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Satellite className={`h-4 w-4 ${SATELLITE_THEME.text}`} />
            {SATELLITE_USAGE_MOCK.label}
            <Badge variant="outline" className={`text-[10px] ${SATELLITE_THEME.badge}`}>D2C</Badge>
            <MetricInfo metricId="satellite-benchmark" />
          </div>
          <Badge variant="outline" className="text-xs">
            {SATELLITE_USAGE_MOCK.current.totalSessions.toLocaleString()} sessions
          </Badge>
        </CardTitle>
        <CardDescription className="text-[11px] text-amber-600">
          Mock data — pending reporting API
        </CardDescription>
      </CardHeader>
      <CardContent>
        <div className="grid grid-cols-1 gap-x-8 gap-y-5 lg:grid-cols-[1fr_auto_1fr] lg:items-stretch">
          <div className="space-y-5">
            <MetricComparisonBar
              label="Download Speed"
              current={SATELLITE_USAGE_MOCK.current.avgSpeed}
              historical={null}
              benchmark={SATELLITE_USAGE_MOCK.industryBenchmark.avgSpeed}
              unit=" Mbps"
              higherIsBetter={true}
            />
            <MetricComparisonBar
              label="Latency"
              current={SATELLITE_USAGE_MOCK.current.avgLatency}
              historical={null}
              benchmark={SATELLITE_USAGE_MOCK.industryBenchmark.avgLatency}
              unit=" ms"
              higherIsBetter={false}
            />
            <MetricComparisonBar
              label="Packet Loss"
              current={SATELLITE_USAGE_MOCK.current.avgPacketLoss}
              historical={null}
              benchmark={SATELLITE_USAGE_MOCK.industryBenchmark.avgPacketLoss}
              unit="%"
              higherIsBetter={false}
            />
          </div>

          <div className="lg:w-72">
            <MetricSparkline data={SATELLITE_USAGE_MOCK.downloadSpeedTrend} unit=" Mbps" />
          </div>

          <div className="space-y-5">
            <MetricComparisonBar
              label="Availability"
              current={SATELLITE_USAGE_MOCK.current.availabilityRate}
              historical={null}
              benchmark={SATELLITE_USAGE_MOCK.industryBenchmark.availabilityRate}
              unit="%"
              higherIsBetter={true}
            />
            <MetricComparisonBar
              label="Peak Speed"
              current={SATELLITE_USAGE_MOCK.current.peakSpeed}
              historical={null}
              benchmark={SATELLITE_USAGE_MOCK.industryBenchmark.peakSpeed}
              unit=" Mbps"
              higherIsBetter={true}
            />
            <MetricComparisonBar
              label="Disconnections"
              current={SATELLITE_USAGE_MOCK.current.avgDisconnections}
              historical={null}
              benchmark={SATELLITE_USAGE_MOCK.industryBenchmark.avgDisconnections}
              unit="/session"
              higherIsBetter={false}
            />
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

export function SatelliteUsagePanel() {
  const sat = SATELLITE_USAGE_MOCK;

  // IDs of pending satellites the operator has "launched" this session. Launching
  // promotes a greyed, 0%-usage slot into a live satellite that carries simulated
  // traffic, gains an orbit track/coverage band on the map, and shows up in the
  // usage totals + table below — all purely front-end mock until the reporting
  // API is wired.
  const [launchedIds, setLaunchedIds] = useState<Set<string>>(() => new Set());
  // Bumped on a timer so launched satellites' simulated usage drifts over time.
  const [usageTick, setUsageTick] = useState(0);

  useEffect(() => {
    if (launchedIds.size === 0) return;
    const id = setInterval(() => setUsageTick((t) => t + 1), USAGE_TICK_MS);
    return () => clearInterval(id);
  }, [launchedIds.size]);

  const launchedSatellites = useMemo(
    () =>
      PENDING_SATELLITES.filter((s) => launchedIds.has(s.id)).map((s) =>
        simulateLaunchedUsage(s, usageTick)
      ),
    [launchedIds, usageTick]
  );

  const remainingPending = useMemo(
    () => PENDING_SATELLITES.filter((s) => !launchedIds.has(s.id)),
    [launchedIds]
  );

  // Established fleet + the satellites launched this session. Both get full
  // active treatment on the map (orbit track, coverage, animated drift).
  const activeSatellites = useMemo(
    () => [...sat.topSatellites, ...launchedSatellites],
    [sat.topSatellites, launchedSatellites]
  );

  // Usage table is ranked by data share so the established fleet stays on top and
  // freshly launched (lighter-traffic) satellites slot in below them.
  const rankedSatellites = useMemo(
    () => [...activeSatellites].sort((a, b) => b.dataSharePct - a.dataSharePct),
    [activeSatellites]
  );

  const handleLaunch = useCallback((id: string) => {
    setLaunchedIds((prev) => {
      if (prev.has(id)) return prev;
      const next = new Set(prev);
      next.add(id);
      return next;
    });
  }, []);

  const handleLaunchAll = useCallback(() => {
    setLaunchedIds(new Set(PENDING_SATELLITES.map((s) => s.id)));
  }, []);

  const handleReset = useCallback(() => {
    setLaunchedIds(new Set());
  }, []);

  // Totals reflect launched satellites only once they're live. Data is derived
  // from sessions via the same per-session average the mock fleet uses.
  const launchedSessions = launchedSatellites.reduce((acc, s) => acc + s.sessions, 0);
  const launchedDataGb = (launchedSessions * SAT_AVG_DATA_MB_PER_SESSION) / 1024;
  const totalSessions = sat.totalSessions + launchedSessions;
  const totalDataGb = Number((sat.totalDataGb + launchedDataGb).toFixed(1));

  return (
    <Card className="border-indigo-200">
      <CardHeader>
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <CardTitle className="flex items-center gap-2">
              <Satellite className={`h-5 w-5 ${SATELLITE_THEME.text}`} />
              {sat.fullLabel} Usage
              <Badge variant="outline" className={`text-[10px] ${SATELLITE_THEME.badge}`}>D2C</Badge>
              <MetricInfo metricId="satellite-usage" />
            </CardTitle>
            <CardDescription>
              Satellite-served traffic relative to terrestrial access types (4G, 5G, WiFi)
            </CardDescription>
          </div>
          <Badge variant="outline" className="text-[10px] border-amber-300 text-amber-700 bg-amber-50 w-fit">
            Mock data — pending reporting API
          </Badge>
        </div>
      </CardHeader>
      <CardContent className="space-y-6">
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
          <div className={`rounded-lg border p-4 bg-gradient-to-br ${SATELLITE_THEME.gradient}`}>
            <div className="text-2xl font-bold text-indigo-700">{sat.overallTimeSharePct}%</div>
            <p className="text-xs text-indigo-600 mt-1 flex items-center gap-1">Share of Time <MetricInfo metricId="satellite-share-time" /></p>
          </div>
          <div className={`rounded-lg border p-4 bg-gradient-to-br ${SATELLITE_THEME.gradient}`}>
            <div className="text-2xl font-bold text-indigo-700">{sat.overallDataSharePct}%</div>
            <p className="text-xs text-indigo-600 mt-1 flex items-center gap-1">Share of Data <MetricInfo metricId="satellite-share-data" /></p>
          </div>
          <div className="rounded-lg border p-4">
            <div className="text-2xl font-bold tabular-nums">{totalSessions.toLocaleString()}</div>
            <p className="text-xs text-muted-foreground mt-1 flex items-center gap-1">SAT Sessions <MetricInfo metricId="satellite-sessions" /></p>
          </div>
          <div className="rounded-lg border p-4">
            <div className="text-2xl font-bold tabular-nums">{totalDataGb.toLocaleString()} GB</div>
            <p className="text-xs text-muted-foreground mt-1 flex items-center gap-1">SAT Data <MetricInfo metricId="satellite-data" /></p>
          </div>
        </div>

        <div>
          <h4 className="text-sm font-semibold mb-3 flex items-center gap-2">
            <Satellite className={`h-4 w-4 ${SATELLITE_THEME.text}`} />
            Satellite Positions
          </h4>
          <SatelliteOrbitMap
            satellites={activeSatellites}
            pendingSatellites={remainingPending}
            launchedIds={launchedIds}
            onLaunch={handleLaunch}
            onLaunchAll={handleLaunchAll}
            onReset={handleReset}
          />
          <p className="text-[11px] text-muted-foreground mt-2">
            Pick a constellation setup (array size, altitude, fleet size, capacity) then
            press Play to simulate coverage — the map shades the ground in deepening blue
            where more capacity accumulates. At the default 10-satellite size you can open
            "Full Constellation" to preview the planned 100-satellite fleet (greyed = not
            launched yet) and click any greyed dot to launch it.
          </p>
        </div>

        <div>
          <h4 className="text-sm font-semibold mb-3 flex items-center gap-2">
            <BarChart3 className="h-4 w-4 text-indigo-500" />
            Top Satellites by Usage
          </h4>
          <div className="rounded-md border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>SAT ID</TableHead>
                  <TableHead>Position</TableHead>
                  <TableHead className="text-right">% Time</TableHead>
                  <TableHead className="text-right">% Data</TableHead>
                  <TableHead className="text-right">Sessions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rankedSatellites.map((s) => {
                  const isLaunched = launchedIds.has(s.id);
                  return (
                    <TableRow key={s.id}>
                      <TableCell className="font-medium">
                        <span className="flex items-center gap-1.5">
                          <Satellite className={`h-3.5 w-3.5 ${SATELLITE_THEME.text}`} />
                          {s.id}
                          {isLaunched && (
                            <Badge
                              variant="outline"
                              className={`text-[9px] px-1 py-0 ${SATELLITE_THEME.badge}`}
                            >
                              Just launched
                            </Badge>
                          )}
                        </span>
                      </TableCell>
                      <TableCell className="text-xs text-muted-foreground tabular-nums">
                        {s.position} · {formatAltitude(s.altitudeKm)}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">{s.timeSharePct}%</TableCell>
                      <TableCell className="text-right tabular-nums">{s.dataSharePct}%</TableCell>
                      <TableCell className="text-right tabular-nums">{s.sessions.toLocaleString()}</TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

export function SatelliteKpiSections() {
  return (
    <>
      <SatelliteBenchmarkCard />
      <SatelliteUsagePanel />
    </>
  );
}
