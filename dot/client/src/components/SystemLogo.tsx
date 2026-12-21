import { useQuery } from "@tanstack/react-query";
import { useTheme, type BrandTheme } from "@/components/ThemeProvider";
import { cn } from "@/lib/utils";

export interface SystemLogoAssetMeta {
  url: string;
  mimeType: string;
  originalFilename: string;
  sizeBytes: number;
  updatedAt: string;
}

export interface SystemBrandingResponse {
  logos: {
    fullLight: SystemLogoAssetMeta | null;
    fullDark: SystemLogoAssetMeta | null;
    iconLight: SystemLogoAssetMeta | null;
    iconDark: SystemLogoAssetMeta | null;
  };
}

export const SYSTEM_BRANDING_QUERY_KEY = ["/api/system-branding"] as const;

export function useSystemBranding() {
  return useQuery<SystemBrandingResponse>({
    queryKey: SYSTEM_BRANDING_QUERY_KEY,
    staleTime: 60_000,
    retry: false,
  });
}

export interface ResolvedSystemLogo {
  visible: boolean;
  src: string | null;
  alt: string;
  isCustom: boolean;
}

export function resolveSystemLogo(
  brandTheme: BrandTheme,
  resolvedTheme: "light" | "dark",
  variant: "full" | "icon",
  logos: SystemBrandingResponse["logos"] | undefined,
): ResolvedSystemLogo {
  // Brand ("oxio") and Other ("oxion") themes always display the default Dot logos.
  if (brandTheme === "oxio" || brandTheme === "oxion") {
    return {
      visible: true,
      src: variant === "full" ? "/logo.svg" : "/favicon.png",
      alt: "Dot",
      isCustom: false,
    };
  }

  // Keep Dot visible until an owner-supplied logo for this theme is available.
  if (!logos) {
    return {visible:true,src:variant === "full" ? "/logo.svg" : "/favicon.png",alt:"Dot",isCustom:false};
  }

  const asset =
    variant === "full"
      ? resolvedTheme === "dark"
        ? logos.fullDark ?? logos.fullLight
        : logos.fullLight
      : resolvedTheme === "dark"
        ? logos.iconDark ?? logos.iconLight
        : logos.iconLight;

  if (!asset?.url) {
    return {visible:true,src:variant === "full" ? "/logo.svg" : "/favicon.png",alt:"Dot",isCustom:false};
  }

  return {
    visible: true,
    src: asset.url,
    alt: "System logo",
    isCustom: true,
  };
}

export function useResolvedSystemLogo(variant: "full" | "icon"): ResolvedSystemLogo {
  const { brandTheme, resolvedTheme } = useTheme();
  const { data } = useSystemBranding();
  return resolveSystemLogo(brandTheme, resolvedTheme, variant, data?.logos);
}

interface SystemLogoProps {
  variant: "full" | "icon";
  className?: string;
  "data-testid"?: string;
}

export function SystemLogo({ variant, className, "data-testid": testId }: SystemLogoProps) {
  const resolved = useResolvedSystemLogo(variant);

  if (!resolved.visible || !resolved.src) {
    return null;
  }

  return (
    <img
      src={resolved.src}
      alt={resolved.alt}
      className={cn("object-contain", className)}
      data-testid={testId ?? `system-logo-${variant}`}
      data-logo-source={resolved.isCustom ? "custom" : "dot"}
    />
  );
}
