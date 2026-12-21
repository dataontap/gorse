import React, { createContext, useContext, useState, useCallback } from "react";
import { type Language, getTranslation } from "@/lib/translations";

interface LanguageContextType {
  language: Language;
  setLanguage: (lang: Language) => void;
  t: (key: string, params?: Record<string, string | number>) => string;
}

const VALID_LANGUAGES: Language[] = ["en", "es", "fr"];

function isValidLanguage(val: string | null): val is Language {
  return val !== null && VALID_LANGUAGES.includes(val as Language);
}

const LanguageContext = createContext<LanguageContextType | undefined>(undefined);

export function LanguageProvider({ children }: { children: React.ReactNode }) {
  const [language, setLanguageState] = useState<Language>(() => {
    if (typeof window === "undefined") return "en";
    const stored = localStorage.getItem("portalLanguage");
    return isValidLanguage(stored) ? stored : "en";
  });

  const setLanguage = useCallback((lang: Language) => {
    setLanguageState(lang);
    localStorage.setItem("portalLanguage", lang);
  }, []);

  const t = useCallback(
    (key: string, params?: Record<string, string | number>) => getTranslation(language, key, params),
    [language]
  );

  return (
    <LanguageContext.Provider value={{ language, setLanguage, t }}>
      {children}
    </LanguageContext.Provider>
  );
}

export function useLanguage() {
  const context = useContext(LanguageContext);
  if (!context) {
    throw new Error("useLanguage must be used within a LanguageProvider");
  }
  return context;
}
