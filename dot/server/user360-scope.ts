/**
 * Server-side org scoping for User 360 staff reads (Task #545).
 *
 * Kept in its own dependency-free module so tests/user360-scope.test.ts can
 * exercise the decision table without importing the route file (which pulls
 * in storage → db → env).
 *
 * - Admin/Owner (effective role): unscoped, may view any subscriber.
 * - Agent bound to an organization: may only view subscribers in the SAME
 *   organization. Cross-org (or org → unassigned target) is refused.
 * - Agent with no organization: org-wide support staff (matches the existing
 *   agent-CRM model where unassigned agents serve the whole roster).
 * - Any other effective role: refused (defence-in-depth behind requireStaff).
 */
export function staffScopeAllows(
  effectiveRole: string,
  actorOrgId: string | null | undefined,
  targetOrgId: string | null | undefined,
): boolean {
  if (effectiveRole === "admin" || effectiveRole === "owner") return true;
  if (effectiveRole !== "agent") return false;
  if (!actorOrgId) return true;
  return targetOrgId === actorOrgId;
}
