export type DataUsageUnit = "KB" | "MB" | "GB";

export function normalizeDataUsageUnit(unit: string | null | undefined): DataUsageUnit {
  const normalized = String(unit || "GB").trim().toUpperCase();
  return normalized === "KB" || normalized === "MB" || normalized === "GB" ? normalized : "GB";
}

export function convertDataUsageAmount(
  amount: number,
  fromUnit: string | null | undefined,
  toUnit: string | null | undefined,
): number {
  const from = normalizeDataUsageUnit(fromUnit);
  const to = normalizeDataUsageUnit(toUnit);
  const megabytes = from === "GB" ? amount * 1024 : from === "KB" ? amount / 1024 : amount;
  return to === "GB" ? megabytes / 1024 : to === "KB" ? megabytes * 1024 : megabytes;
}

export function calculateDataRemaining(
  used: number,
  limit: number,
): number {
  return Math.max(0, limit - used);
}