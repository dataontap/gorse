import type { ReactNode } from "react";
import { RoleRoute } from "./RoleRoute";

// Owner-only guard. Non-owners (including admins) are sent home.
export function OwnerRoute({ children }: { children: ReactNode }) {
  return (
    <RoleRoute isAllowed={(u) => u.role === "owner"}>{children}</RoleRoute>
  );
}
