import { cn } from "@/lib/utils";

export interface AgentKpiSparklineProps {
  values: Array<number | null>;
  // When true, higher values are good (green when trending up). When false
  // (e.g. avg time-to-close), lower values are good and the colour inverts.
  higherIsBetter?: boolean;
  className?: string;
  testId?: string;
  ariaLabel?: string;
}

export function AgentKpiSparkline({
  values,
  higherIsBetter = true,
  className,
  testId,
  ariaLabel,
}: AgentKpiSparklineProps) {
  const cleaned = values.map((v) => (v == null || !isFinite(v) ? null : v));
  const numeric = cleaned.filter((v): v is number => v != null);
  if (numeric.length < 2) {
    return (
      <div
        className={cn("h-8 text-[10px] text-muted-foreground italic flex items-center", className)}
        data-testid={testId ? `${testId}-empty` : undefined}
      >
        not enough data
      </div>
    );
  }
  const min = Math.min(...numeric);
  const max = Math.max(...numeric);
  const width = 100;
  const height = 28;
  const range = max - min || 1;
  const step = cleaned.length > 1 ? width / (cleaned.length - 1) : 0;
  const points = cleaned.map((v, i) =>
    v == null ? null : { x: i * step, y: height - ((v - min) / range) * height },
  );
  let d = "";
  let penDown = false;
  for (const p of points) {
    if (p == null) {
      penDown = false;
      continue;
    }
    d += `${penDown ? "L" : "M"}${p.x.toFixed(2)} ${p.y.toFixed(2)} `;
    penDown = true;
  }
  // Direction sign comes from comparing the first and last non-null buckets.
  const first = numeric[0];
  const last = numeric[numeric.length - 1];
  const trendingUp = last > first;
  const positive = higherIsBetter ? trendingUp : !trendingUp;
  const stroke = last === first ? "rgb(148 163 184)" : positive ? "rgb(22 163 74)" : "rgb(220 38 38)";
  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      className={cn("h-8 w-full", className)}
      preserveAspectRatio="none"
      data-testid={testId}
      role="img"
      aria-label={ariaLabel ?? `trend across ${numeric.length} buckets`}
    >
      <path d={d.trim()} fill="none" stroke={stroke} strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
    </svg>
  );
}
