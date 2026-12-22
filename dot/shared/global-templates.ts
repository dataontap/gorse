/** Fixed identities of Dot's built-in global plan templates. */
export const DEFAULT_TEMPLATE_UID = "83100000-0000-4000-8000-000000000010"; // GLOBAL PAYG
export const UNLIMITED_30_TEMPLATE_UID = "83100000-0000-4000-8000-000000000011";
export const NORTH_AMERICA_45_TEMPLATE_UID = "83100000-0000-4000-8000-000000000012";

export function isDefaultTemplate(template: { templateUid?: string | null }): boolean {
  return template.templateUid === DEFAULT_TEMPLATE_UID;
}

/** Put the default template first and keep every other template in order. */
export function defaultTemplateFirst<T extends { templateUid?: string | null }>(templates: T[]): T[] {
  return [...templates.filter(isDefaultTemplate), ...templates.filter((t) => !isDefaultTemplate(t))];
}
