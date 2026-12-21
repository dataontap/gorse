import { useQuery } from "@tanstack/react-query";

interface RecoveryStatus {
  recoveryMode: boolean;
  message?: string;
}

/**
 * Recovery mode intentionally serves a restricted auth/navigation surface.
 * Keep this independent of the current-user request so it is visible before
 * sign-in and does not require any database access.
 */
export function RecoveryModeBanner() {
  const { data } = useQuery<RecoveryStatus>({
    queryKey: ["/api/recovery-status"],
    retry: false,
    staleTime: Infinity,
  });

  if (!data?.recoveryMode) return null;

  return (
    <div
      role="status"
      className="sticky top-0 z-[100] border-b border-amber-500/40 bg-amber-100 px-4 py-2 text-center text-sm font-medium text-amber-950 dark:bg-amber-950 dark:text-amber-100"
    >
      Recovery mode is active. Data screens are unavailable; only account session actions are available. Changes, integrations, and operational actions are disabled.
    </div>
  );
}