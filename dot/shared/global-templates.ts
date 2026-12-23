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

export const GLOBAL_PAYG_ID = '07e0b1a8-9958-4417-9571-b7d1c1bfa2c8';
export const GLOBAL_PAYG_SECONDS = 315360000;
export type ValidityChoice = {selection: 'custom' | 'maximum'; seconds: number};
export interface PaygValidity {
  current: string;
  environment: string;
  version: number | null;
  binding: string;
  maximum: number | null;
  source: string | null;
  reason: string | null;
  saved: ValidityChoice | null;
  draft: { duration: 'Custom'; customDuration: number } | null;
  editable: boolean;
  carrierRequest: {plan: {parentPlanId: typeof GLOBAL_PAYG_ID; duration: typeof GLOBAL_PAYG_SECONDS}} | null;
}

/** Purchase terms, not the latest catalog description, govern existing lines. */
export function hasLongPaygValidity(sub: {planId: string; metadata?: unknown}) {
  return sub.planId === GLOBAL_PAYG_ID &&
    (sub.metadata as {validitySeconds?:unknown} | null)?.validitySeconds === GLOBAL_PAYG_SECONDS;
}

export function featuredCheckoutUrl(template: {templateUid?:string|null}, data: Record<string,unknown>) {
  return isDefaultTemplate(template) && data.oxioPlanId === GLOBAL_PAYG_ID && data.generalDataAmount === 10 &&
    data.generalDataUnit === 'GB' && data.voiceType === 'NoVoice' && data.smsType === 'NoSMS'
    ? '/checkout?plan=global-payg' : null;
}
