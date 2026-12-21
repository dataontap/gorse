import { sessionPool } from "@shared/db";

export type LegacySourceActor = { role?: string; organizationId?: string | null };

export function isOwnerSourceActor(actor: LegacySourceActor): boolean {
  return actor.role === "owner";
}

/** Only legacy registry fields may cross the generic CRUD boundary. */
const LEGACY_EDITABLE_FIELDS = new Set([
  "name", "description", "sourceType", "endpoint", "authType", "dataFormat",
  "dataMapping", "pollingInterval", "status", "tags", "metadata",
]);
const LEGACY_CREATE_FIELDS = new Set([
  ...LEGACY_EDITABLE_FIELDS, "organizationId", "isEnabled",
]);

export function legacySourceUpdate(input: unknown): Record<string, unknown> | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const entries = Object.entries(input as Record<string, unknown>);
  if (!entries.length || entries.some(([key]) => !LEGACY_EDITABLE_FIELDS.has(key))) return null;
  return Object.fromEntries(entries);
}
export function legacySourceCreate(input: unknown): Record<string, unknown> | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const entries = Object.entries(input as Record<string, unknown>);
  if (!entries.length || entries.some(([key]) => !LEGACY_CREATE_FIELDS.has(key))) return null;
  return Object.fromEntries(entries);
}

/**
 * Reads only the guard columns. Writes must also use the corresponding SQL
 * predicate in storage: this precheck is for an intentional 404, not TOCTOU
 * authorization.
 */
export async function canAccessLegacySource(id: string, actor: LegacySourceActor): Promise<boolean> {
  const result = await sessionPool.query(
    `SELECT organization_id, COALESCE(observability_managed, false) AS observability_managed
       FROM data_sources WHERE id = $1 LIMIT 1`,
    [id],
  );
  const source = result.rows[0];
  if (!source || source.observability_managed) return false;
  return isOwnerSourceActor(actor) || (!!actor.organizationId && source.organization_id === actor.organizationId);
}

export function legacyOrganizationScope(actor: LegacySourceActor, requested?: string): string | undefined {
  if (isOwnerSourceActor(actor)) return requested;
  return actor.organizationId ?? undefined;
}