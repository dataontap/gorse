export const PLAN_AUTHOR_ROLES = ["owner", "admin", "agent"] as const;

export function canAuthorPlans(role: string | null | undefined): boolean {
  return PLAN_AUTHOR_ROLES.includes(role as (typeof PLAN_AUTHOR_ROLES)[number]);
}