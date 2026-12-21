import { Check, Moon, Monitor, Sun } from "lucide-react";
import { useTheme } from "./ThemeProvider";
import { useLanguage } from "./LanguageProvider";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

export function ThemeToggle() {
  const { theme, setTheme, resolvedTheme, brandTheme, setBrandTheme } = useTheme();
  const { t } = useLanguage();

  return (
    <div className="flex items-center gap-1">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon" className="h-9 w-9 rounded-full" data-testid="button-theme-toggle">
            {resolvedTheme === "dark" ? (
              <Moon className="h-4 w-4 transition-transform" />
            ) : (
              <Sun className="h-4 w-4 transition-transform" />
            )}
            <span className="sr-only">Toggle theme</span>
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem
            onClick={() => setTheme("light")}
            className={theme === "light" ? "bg-accent" : ""}
            data-testid="theme-option-light"
          >
            <Sun className="mr-2 h-4 w-4" />
            {t("theme.light")}
            {theme === "light" && <Check className="ml-auto h-4 w-4" />}
          </DropdownMenuItem>
          <DropdownMenuItem
            onClick={() => setTheme("dark")}
            className={theme === "dark" ? "bg-accent" : ""}
            data-testid="theme-option-dark"
          >
            <Moon className="mr-2 h-4 w-4" />
            {t("theme.dark")}
            {theme === "dark" && <Check className="ml-auto h-4 w-4" />}
          </DropdownMenuItem>
          <DropdownMenuItem
            onClick={() => setTheme("system")}
            className={theme === "system" ? "bg-accent" : ""}
            data-testid="theme-option-system"
          >
            <Monitor className="mr-2 h-4 w-4" />
            {t("theme.system")}
            {theme === "system" && <Check className="ml-auto h-4 w-4" />}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuLabel className="text-xs text-muted-foreground">
            {t("theme.brand")}
          </DropdownMenuLabel>
          <DropdownMenuItem
            onClick={() => setBrandTheme("default")}
            className={brandTheme === "default" ? "bg-accent" : ""}
            data-testid="brand-option-default"
          >
            <span className="mr-2 text-base">{"\u25CB"}</span>
            {t("theme.brandDefault")}
            {brandTheme === "default" && <Check className="ml-auto h-4 w-4" />}
          </DropdownMenuItem>
          <DropdownMenuItem
            onClick={() => setBrandTheme("oxio")}
            className={brandTheme === "oxio" ? "bg-accent" : ""}
            data-testid="brand-option-oxio"
          >
            <span className="mr-2 text-base">{"\u25C9"}</span>
            {t("theme.brandOxio")}
            {brandTheme === "oxio" && <Check className="ml-auto h-4 w-4" />}
          </DropdownMenuItem>
          <DropdownMenuItem
            onClick={() => setBrandTheme("oxion")}
            className={brandTheme === "oxion" ? "bg-accent" : ""}
            data-testid="brand-option-oxion"
          >
            <span className="mr-2 text-base">{"\u2B22"}</span>
            {t("theme.brandOxion")}
            {brandTheme === "oxion" && <Check className="ml-auto h-4 w-4" />}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
