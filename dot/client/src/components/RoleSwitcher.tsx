import { useLocation } from "wouter";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Check, Loader2, LogOut, UserCog, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { isPortalPreviewSession, portalReturnPath, broadcastPortalSession } from "@/hooks/use-portal";

type PreviewRole = "admin" | "agent" | "partner" | "user" | "tester" | "curp";

interface AuthUser {
  id: string;
  role: string;
  realRole?: string | null;
  viewAsRole?: PreviewRole | null;
}

const ROLE_LABELS: Record<PreviewRole, string> = {
  admin: "Admin",
  agent: "Agent",
  partner: "Partner",
  user: "User",
  tester: "Tester",
  curp: "CURP Self-Service",
};

const ROLE_LANDING: Record<PreviewRole, string> = {
  admin: "/admin",
  agent: "/me",
  partner: "/partner",
  user: "/me",
  tester: "/me",
  curp: "/curp",
};

export function RoleSwitcher() {
  const { toast } = useToast();
  const [, setLocation] = useLocation();
  const { data: user } = useQuery<AuthUser>({
    queryKey: ["/api/auth/user"],
    retry: false,
  });

  const realRole = user?.realRole ?? user?.role;
  const currentViewAs = user?.viewAsRole ?? null;

  const setRoleMutation = useMutation({
    mutationFn: (role: PreviewRole) =>
      apiRequest("POST", "/api/auth/role-view", { role }),
    onSuccess: async (_data, role) => {
      if (isPortalPreviewSession() && role !== "user") {
        portalReturnPath();
        broadcastPortalSession("exit");
      }
      await queryClient.invalidateQueries({ queryKey: ["/api/auth/user"] }, { throwOnError: true });
      await queryClient.invalidateQueries();
      toast({ title: `Previewing as ${ROLE_LABELS[role]}` });
      setLocation(ROLE_LANDING[role]);
    },
    onError: (error: Error) => {
      toast({
        title: "Failed to start role preview",
        description: error.message,
        variant: "destructive",
      });
    },
  });

  const exitRoleMutation = useMutation({
    mutationFn: () => apiRequest("DELETE", "/api/auth/role-view"),
    onSuccess: async () => {
      if (isPortalPreviewSession()) {
        const path = portalReturnPath();
        broadcastPortalSession("exit");
        queryClient.clear();
        window.location.assign(path);
        return;
      }
      await queryClient.invalidateQueries({ queryKey: ["/api/auth/user"] }, { throwOnError: true });
      await queryClient.invalidateQueries();
      toast({ title: "Exited role view" });
      setLocation("/");
    },
    onError: (error: Error) => {
      toast({
        title: "Failed to exit role view",
        description: error.message,
        variant: "destructive",
      });
    },
  });

  if (realRole !== "admin" && realRole !== "owner") {
    return null;
  }

  const allowedRoles: PreviewRole[] =
    realRole === "owner"
      ? ["admin", "agent", "partner", "user", "tester", "curp"]
      : ["agent", "partner", "user", "tester", "curp"];

  const isPending = setRoleMutation.isPending || exitRoleMutation.isPending;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="h-10 w-10 relative"
          data-testid="button-role-switcher"
          aria-label="Switch role view"
        >
          {isPending ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : currentViewAs ? (
            <UserCog className="h-4 w-4 text-amber-500" />
          ) : (
            <Users className="h-4 w-4" />
          )}
          {currentViewAs && (
            <span className="absolute top-1.5 right-1.5 h-2 w-2 rounded-full bg-amber-500" />
          )}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56 z-[9999]">
        <DropdownMenuLabel>View as role</DropdownMenuLabel>
        <DropdownMenuSeparator />
        {allowedRoles.map((role) => {
          const active = currentViewAs === role;
          return (
            <DropdownMenuItem
              key={role}
              disabled={isPending || active}
              onClick={() => setRoleMutation.mutate(role)}
              data-testid={`menu-role-view-${role}`}
              className="flex items-center justify-between gap-2"
            >
              <span>{ROLE_LABELS[role]}</span>
              {active && <Check className="h-4 w-4 text-amber-500" />}
            </DropdownMenuItem>
          );
        })}
        {currentViewAs && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              disabled={isPending}
              onClick={() => exitRoleMutation.mutate()}
              data-testid="menu-role-view-exit"
              className="flex items-center gap-2"
            >
              <LogOut className="h-4 w-4" />
              Exit role view
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
