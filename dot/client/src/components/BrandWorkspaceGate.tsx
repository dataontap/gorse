import { useEffect, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { getQueryFn } from "@/lib/queryClient";
import BrandWorkspace, { WorkspaceLoading } from "@/pages/brand-workspace";
import { isWorkspaceTransitioning, useWorkspaceTabSync, WORKSPACE_EVENT, type WorkspaceUser } from "@/hooks/use-brand-workspace";
import { ReturnToOwner } from "@/components/BrandWorkspaceSwitcher";

export function BrandWorkspaceGate({ children }: { children: ReactNode }) {
  const [transition, setTransition] = useState(isWorkspaceTransitioning);
  const auth = useQuery<WorkspaceUser | null>({
    queryKey: ["/api/auth/user"], queryFn: getQueryFn({ on401: "returnNull" }), retry: false,
    refetchInterval: 15_000, refetchIntervalInBackground: true,
    refetchOnWindowFocus: true, refetchOnMount: "always",
  });
  useWorkspaceTabSync();
  useEffect(() => {
    const listener = () => setTransition(true);
    window.addEventListener(WORKSPACE_EVENT, listener);
    return () => window.removeEventListener(WORKSPACE_EVENT, listener);
  }, []);
  if (transition || auth.isLoading) return <WorkspaceLoading />;
  // Query retains last-success data after polling errors. Never render it here.
  if (auth.isError) return <main className="bw-neutral flex items-center justify-center p-8"><div role="alert" className="space-y-4 max-w-md"><h1 className="text-xl font-semibold">Unable to verify your workspace</h1><p>Workspace content is hidden until your account can be verified again.</p><button onClick={() => auth.refetch()}>Try again</button>{(auth.data?.realRole ?? auth.data?.role) === "owner" && <ReturnToOwner />}</div></main>;
  if (auth.data?.role === "brandadmin") return <BrandWorkspace user={auth.data} />;
  if (window.location.pathname === "/brand-workspace" && auth.data) return <main className="bw-neutral flex items-center justify-center p-6"><div className="max-w-md space-y-5"><h1 className="text-2xl font-semibold">Brand workspace</h1>{(auth.data.realRole ?? auth.data.role) === "owner" ? <p>Choose a brand to open from <a className="underline" href="/admin/brand-management">Brand Management</a>.</p> : <p>Your account is not assigned to a brand workspace.</p>}<a className="underline text-sm" href="/me">Return to My account</a></div></main>;
  return <>{children}</>;
}
