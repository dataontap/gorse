import type { ReactNode } from "react";
import { RoleRoute } from "./RoleRoute";

// Authenticated-only guard — passes any signed-in user, redirects guests
// to /login. Thin wrapper around the shared <RoleRoute>.
export function ProtectedRoute({ children }: { children: ReactNode }) {
  return <RoleRoute isAllowed={null}>{children}</RoleRoute>;
}
