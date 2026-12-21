import { en } from "./en";
import { es } from "./es";
import { fr } from "./fr";

export type Language = "en" | "es" | "fr";

const translations: Record<Language, Record<string, string>> = { en, es, fr };

export function getTranslation(lang: Language, key: string, params?: Record<string, string | number>): string {
  let value = translations[lang]?.[key] || translations.en[key] || key;
  if (params) {
    Object.entries(params).forEach(([k, v]) => {
      value = value.replace(`{${k}}`, String(v));
    });
  }
  return value;
}

export const LANGUAGE_OPTIONS: { code: Language; label: string; flag: string }[] = [
  { code: "en", label: "EN", flag: "\u{1F1FA}\u{1F1F8}" },
  { code: "es", label: "ES", flag: "\u{1F1F2}\u{1F1FD}" },
  { code: "fr", label: "FR", flag: "\u{1F1EB}\u{1F1F7}" },
];
