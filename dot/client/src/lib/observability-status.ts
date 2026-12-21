/** Exact statuses only: "disconnected" and "unverified" are not successes. */
export function sourceStatusClass(status: string): string {
  const value = status.toLowerCase();
  if (["blocked", "error", "disconnected"].includes(value)) return "border-red-300 bg-red-50 text-red-700";
  if (["connected", "verified", "healthy"].includes(value)) return "border-emerald-300 bg-emerald-50 text-emerald-700";
  return "border-amber-300 bg-amber-50 text-amber-700";
}