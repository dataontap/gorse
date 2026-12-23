import { createContext, useContext, useEffect, useState } from "react";

type Theme = "light" | "dark" | "system";
export type BrandTheme = "default" | "oxio" | "oxion";

const VALID_BRAND_THEMES: BrandTheme[] = ["default", "oxio", "oxion"];

interface ThemeContextType {
  theme: Theme;
  resolvedTheme: "light" | "dark";
  setTheme: (theme: Theme) => void;
  brandTheme: BrandTheme;
  setBrandTheme: (brand: BrandTheme) => void;
}

const ThemeContext = createContext<ThemeContextType>({
  theme: "dark",
  resolvedTheme: "dark",
  setTheme: () => {},
  brandTheme: "default",
  setBrandTheme: () => {},
});

function getSystemTheme(): "light" | "dark" {
  if (typeof window === "undefined") return "light";
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

/** Dark until the person picks light, dark or system. */
function readStoredTheme(): Theme {
  if (typeof window === "undefined") return "dark";
  const stored = localStorage.getItem("theme");
  return stored === "light" || stored === "system" ? stored : "dark";
}

function readStoredBrandTheme(): BrandTheme {
  if (typeof window === "undefined") return "default";
  const stored = localStorage.getItem("brandTheme") as BrandTheme | null;
  if (stored && VALID_BRAND_THEMES.includes(stored)) return stored;
  return "default";
}

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const [theme, setThemeState] = useState<Theme>(readStoredTheme);

  const [resolvedTheme, setResolvedTheme] = useState<"light" | "dark">(() => {
    const stored = readStoredTheme();
    return stored === "system" ? getSystemTheme() : stored;
  });

  const [brandTheme, setBrandThemeState] = useState<BrandTheme>(() => readStoredBrandTheme());

  useEffect(() => {
    const resolved = theme === "system" ? getSystemTheme() : theme;
    setResolvedTheme(resolved);

    const root = document.documentElement;
    root.classList.remove("light", "dark");
    root.classList.add(resolved);
  }, [theme]);

  useEffect(() => {
    if (theme !== "system") return;
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const handler = (e: MediaQueryListEvent) => {
      const resolved = e.matches ? "dark" : "light";
      setResolvedTheme(resolved);
      document.documentElement.classList.remove("light", "dark");
      document.documentElement.classList.add(resolved);
    };
    mq.addEventListener("change", handler);
    return () => mq.removeEventListener("change", handler);
  }, [theme]);

  useEffect(() => {
    // OXION and Dot are mutually exclusive — toggle whichever class matches
    // and remove the others so the cascaded brand tokens stay clean.
    const root = document.documentElement;
    root.classList.remove("theme-oxio", "theme-oxion");
    if (brandTheme === "oxio") root.classList.add("theme-oxio");
    else if (brandTheme === "oxion") root.classList.add("theme-oxion");
  }, [brandTheme]);

  const setTheme = (newTheme: Theme) => {
    setThemeState(newTheme);
    localStorage.setItem("theme", newTheme);
  };

  const setBrandTheme = (brand: BrandTheme) => {
    setBrandThemeState(brand);
    localStorage.setItem("brandTheme", brand);
  };

  return (
    <ThemeContext.Provider value={{ theme, resolvedTheme, setTheme, brandTheme, setBrandTheme }}>
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme() {
  const context = useContext(ThemeContext);
  if (!context) {
    throw new Error("useTheme must be used within a ThemeProvider");
  }
  return context;
}
