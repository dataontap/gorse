import { useState, useEffect } from "react";

/**
 * Returns a live countdown string in "M:SS" format, updating every second.
 * Returns null when expiresAt is null (no active countdown).
 */
export function useCountdown(expiresAt: number | null): string | null {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!expiresAt) return;
    setNow(Date.now()); // sync immediately so the first render shows the correct remaining time
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [expiresAt]);
  if (!expiresAt) return null;
  const remaining = Math.max(0, expiresAt - now);
  const m = Math.floor(remaining / 60000);
  const s = Math.floor((remaining % 60000) / 1000);
  return `${m}:${String(s).padStart(2, "0")}`;
}
