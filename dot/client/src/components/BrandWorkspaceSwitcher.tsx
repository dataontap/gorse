import { ArrowLeft } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useWorkspaceSwitch } from "@/hooks/use-brand-workspace";
import { useMutation } from "@tanstack/react-query";
import { broadcastWorkspaceLogout } from "@/hooks/use-brand-workspace";
import { useAppSignOut } from "@/hooks/use-app-sign-out";
import { useLogoutConfirm } from "@/components/LogoutConfirmDialog";

export function WorkspaceSignOut() {
  const appSignOut = useAppSignOut();
  const logout = useMutation({
    // Clears app context + Clerk session (useAppSignOut) and tells the other
    // tabs to drop their workspace context too.
    mutationFn: () => appSignOut({ beforeSignOut: () => broadcastWorkspaceLogout() }),
  });
  const logoutConfirm = useLogoutConfirm(() => logout.mutate());
  return <div>{logoutConfirm.dialog}<Button variant="ghost" className="w-full" disabled={logout.isPending} onClick={logoutConfirm.request}>{logout.isPending ? "Signing out…" : "Sign out"}</Button>{logout.isError && <p role="alert" className="text-sm text-destructive">{logout.error.message}</p>}</div>;
}

export function ReturnToOwner() {
  const change = useWorkspaceSwitch();
  return <div className="space-y-2">
    <Button variant="outline" className="gap-2 w-full" disabled={change.isPending} onClick={() => change.mutate(null)}><ArrowLeft className="h-4 w-4" />{change.isPending ? "Returning…" : "Return to Owner"}</Button>
    {change.isError && <p role="alert" className="text-sm text-destructive">{change.error.message}</p>}
  </div>;
}
